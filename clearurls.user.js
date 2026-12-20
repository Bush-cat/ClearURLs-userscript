// ==UserScript==
// @name         ClearURLs
// @namespace    https://github.com/Bush-cat/ClearURLs-userscript
// @version      1.28.0
// @description  Removes tracking elements from URLs. Userscript port of the ClearURLs browser extension.
// @author       Bushcat (userscript port), Kevin Röbert (ClearURLs Addon);
// @license      LGPL-3.0-or-later
// @homepageURL  https://github.com/Bush-cat/ClearURLs-userscript
// @supportURL   https://github.com/Bush-cat/ClearURLs-userscript/issues
// @updateURL    https://raw.githubusercontent.com/Bush-cat/ClearURLs-userscript/main/clearurls.user.js
// @downloadURL  https://raw.githubusercontent.com/Bush-cat/ClearURLs-userscript/main/clearurls.user.js
// @match        *://*/*
// @run-at       document-start
// @sandbox      JavaScript
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @grant        GM_getResourceText
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// @connect      rules2.clearurls.xyz
// @resource     rules https://rules2.clearurls.xyz/data.minify.json
// ==/UserScript==

/*
 * ClearURLs
 * Copyright (c) 2017-2026 Kevin Röbert
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Lesser General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Lesser General Public License for more details.
 *
 * You should have received a copy of the GNU Lesser General Public License
 * along with this program.  If not, see <http://www.gnu.org/licenses/>.
 *
 * Userscript port of https://github.com/ClearURLs/Addon.
 * The URL cleaning core (rules, raw rules, referral marketing, exceptions,
 * redirections, domain blocking) is taken from the add-on. Browser extension
 * APIs (webRequest, tabs, contextMenus, ...) are replaced with page-level
 * equivalents, see the README section in the accompanying notes.
 */

(function () {
    'use strict';

    const RULES_URL = 'https://rules2.clearurls.xyz/data.minify.json';
    const HASH_URL = 'https://rules2.clearurls.xyz/rules.minify.hash';
    const UPDATE_INTERVAL = 24 * 60 * 60 * 1000;
    const MAX_CLEANING_ROUNDS = 20;
    const siteBlockedAlert = 'javascript:void(0)';
    const ALLOW_BLOCKED_KEY = '__clearurls_allow_blocked_site';

    const DEFAULT_SETTINGS = {
        globalStatus: true,
        domainBlocking: true,
        // As in the add-on: true means referral marketing is allowed (those rules are not applied).
        referralMarketing: true,
        localHostsSkipping: true,
        pingBlocking: true,
        historyListenerEnabled: true,
        linkCleaning: true,
        requestCleaning: true,
    };

    const storage = Object.assign({}, DEFAULT_SETTINGS, GM_getValue('settings', {}));
    const pageWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
    const isTopFrame = window.top === window.self;

    // ##################################################################
    // # Utilities from the add-on (core_js/utils)                      #
    // ##################################################################

    /*
     * ClearURLs
     * Copyright (c) 2017-2022 Kevin Röbert.
     *
     * This program is free software: you can redistribute it and/or modify
     * it under the terms of the GNU Lesser General Public License as published by
     * the Free Software Foundation, either version 3 of the License, or
     * (at your option) any later version.
     *
     * This program is distributed in the hope that it will be useful,
     * but WITHOUT ANY WARRANTY; without even the implied warranty of
     * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
     * GNU Lesser General Public License for more details.
     *
     * You should have received a copy of the GNU Lesser General Public License
     * along with this program.  If not, see <http://www.gnu.org/licenses/>.
     */

    /**
     * Models a hash parameter of a given {@link URL}.
     */
    class URLHashParams {
        constructor(url) {
            // Null entries retain empty segments without exposing them as keys.
            Object.defineProperty(this, "_params", {
                enumerable: true,
                configurable: true,
                writable: true,
                value: void 0
            });
            this._params = [];
            const hash = url.hash.slice(1);
            const params = hash === '' ? [] : hash.split('&');
            for (const p of params) {
                if (p === '') {
                    this._params.push(null);
                    continue;
                }
                const separator = p.indexOf('=');
                const key = separator < 0 ? p : p.slice(0, separator);
                const value = separator < 0 ? null : p.slice(separator + 1);
                this._params.push([key, value]);
            }
        }
        /** Number of segments, including empty segments and duplicate entries. */
        get size() {
            return this._params.length;
        }
        append(name, value = null) {
            this._params.push([name, value]);
        }
        delete(name) {
            this.deleteMatching(key => key === name);
        }
        /** Delete matching entries and report whether any were removed. */
        deleteMatching(predicate) {
            const size = this._params.length;
            this._params = this._params.filter(param => param === null || !predicate(param[0], param[1]));
            return this._params.length < size;
        }
        get(name) {
            for (const param of this._params) {
                if (param !== null && param[0] === name)
                    return param[1];
            }
            return null;
        }
        getAll(name) {
            const values = new Set();
            for (const param of this._params) {
                if (param !== null && param[0] === name)
                    values.add(param[1]);
            }
            return values;
        }
        keys() {
            const keys = new Set();
            for (const param of this._params) {
                if (param !== null)
                    keys.add(param[0]);
            }
            return keys.values();
        }
        toString() {
            const rtn = [];
            this._params.forEach(param => {
                if (param === null) {
                    rtn.push('');
                }
                else if (param[1] !== null) {
                    rtn.push(param[0] + '=' + param[1]);
                }
                else {
                    rtn.push(param[0]);
                }
            });
            return rtn.join('&');
        }
    }

    const { decodeRedirectTarget, compileDeclaredRedirect } = (() => {
        const modules = new Map();
        function define(name, dependencies, factory) {
            const exports = {};
            const imports = dependencies.map(dependency => {
                if (dependency === "require") return undefined;
                if (dependency === "exports") return exports;
                if (!modules.has(dependency)) throw new Error("Unsupported redirect module dependency: " + dependency);
                return modules.get(dependency);
            });
            factory(...imports);
            modules.set(name, exports);
        }

    /*
     * ClearURLs
     * Copyright (c) 2017-2026 Kevin Röbert.
     *
     * This program is free software: you can redistribute it and/or modify
     * it under the terms of the GNU Lesser General Public License as published by
     * the Free Software Foundation, either version 3 of the License, or
     * (at your option) any later version.
     *
     * This program is distributed in the hope that it will be useful,
     * but WITHOUT ANY WARRANTY; without even the implied warranty of
     * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
     * GNU Lesser General Public License for more details.
     *
     * You should have received a copy of the GNU Lesser General Public License
     * along with this program.  If not, see <http://www.gnu.org/licenses/>.
     */
    define("redirect/percentEscapes", ["require", "exports"], function (require, exports) {
        "use strict";
        Object.defineProperty(exports, "__esModule", { value: true });
        exports.decodePercent = decodePercent;
        function decodePercent(value) {
            try {
                return decodeURIComponent(value);
            }
            catch (_a) {
                return null;
            }
        }
    });
    /*
     * ClearURLs
     * Copyright (c) 2017-2026 Kevin Röbert.
     *
     * This program is free software: you can redistribute it and/or modify
     * it under the terms of the GNU Lesser General Public License as published by
     * the Free Software Foundation, either version 3 of the License, or
     * (at your option) any later version.
     *
     * This program is distributed in the hope that it will be useful,
     * but WITHOUT ANY WARRANTY; without even the implied warranty of
     * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
     * GNU Lesser General Public License for more details.
     *
     * You should have received a copy of the GNU Lesser General Public License
     * along with this program.  If not, see <http://www.gnu.org/licenses/>.
     */
    define("redirect/url", ["require", "exports"], function (require, exports) {
        "use strict";
        Object.defineProperty(exports, "__esModule", { value: true });
        exports.urlComponentBoundary = void 0;
        exports.isValidRedirectInput = isValidRedirectInput;
        exports.parseUrlWithHost = parseUrlWithHost;
        const rawControls = /[\u0000-\u001f\u007f-\u009f]/;
        const unpairedSurrogate = /[\ud800-\udbff](?![\udc00-\udfff])|(?:^|[^\ud800-\udbff])[\udc00-\udfff]/;
        exports.urlComponentBoundary = /[/\\?#]/;
        function isValidRedirectInput(value) {
            return value.length > 0 && !rawControls.test(value) && !unpairedSurrogate.test(value);
        }
        // Use the parsed URL for validation while retaining the captured text for redirects.
        function parseUrlWithHost(value) {
            try {
                const url = new URL(value);
                return url.hostname ? url : null;
            }
            catch (_a) {
                return null;
            }
        }
    });
    /*
     * ClearURLs
     * Copyright (c) 2017-2026 Kevin Röbert.
     *
     * This program is free software: you can redistribute it and/or modify
     * it under the terms of the GNU Lesser General Public License as published by
     * the Free Software Foundation, either version 3 of the License, or
     * (at your option) any later version.
     *
     * This program is distributed in the hope that it will be useful,
     * but WITHOUT ANY WARRANTY; without even the implied warranty of
     * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
     * GNU Lesser General Public License for more details.
     *
     * You should have received a copy of the GNU Lesser General Public License
     * along with this program.  If not, see <http://www.gnu.org/licenses/>.
     */
    define("redirect/declared", ["require", "exports", "redirect/percentEscapes", "redirect/url"], function (require, exports, percentEscapes_1, url_1) {
        "use strict";
        Object.defineProperty(exports, "__esModule", { value: true });
        exports.getRedirectOperation = getRedirectOperation;
        exports.validateDeclaredTarget = validateDeclaredTarget;
        exports.decodeDeclaredRedirect = decodeDeclaredRedirect;
        const httpPrefix = /^https?:\/\//i;
        const schemePrefix = /^[a-z][a-z\d+.-]*:/i;
        const bareHostWithPort = /^(?:[^:]+\.[^:]*|localhost):\d+$/i;
        function decodeBase64(value, format) {
            if (value === '') {
                return '';
            }
            const urlSafe = format === 'base64url';
            const alphabet = urlSafe ? /^[a-z\d_-]+={0,2}$/i : /^[a-z\d+/]+={0,2}$/i;
            if (!alphabet.test(value))
                return null;
            const input = urlSafe ? value.replace(/-/g, '+').replace(/_/g, '/') : value;
            try {
                const binary = atob(input);
                const canonical = btoa(binary);
                // A round trip checks padding and unused bits. Base64url also permits omitted padding.
                if (input !== canonical && (!urlSafe || input !== canonical.replace(/=+$/, '')))
                    return null;
                const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
                return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
            }
            catch (_a) {
                return null;
            }
        }
        function encodeBase64(value) {
            const bytes = new TextEncoder().encode(value);
            const binary = Array.from(bytes, byte => String.fromCharCode(byte)).join('');
            return btoa(binary);
        }
        const operations = {
            urlDecode: percentEscapes_1.decodePercent,
            formDecode: (value) => (0, percentEscapes_1.decodePercent)(value.replace(/\+/g, ' ')),
            base64Decode: (value) => decodeBase64(value, 'base64'),
            base64UrlDecode: (value) => decodeBase64(value, 'base64url'),
            urlEncode: encodeURIComponent,
            base64Encode: encodeBase64,
        };
        function isOperationName(name) {
            return Object.prototype.hasOwnProperty.call(operations, name);
        }
        function getRedirectOperation(name) {
            return typeof name === 'string' && isOperationName(name)
                ? operations[name]
                : undefined;
        }
        function applyDecodeStep(value, step) {
            switch (step) {
                case 'percent': return operations.urlDecode(value);
                case 'form': return operations.formDecode(value);
                case 'base64': return operations.base64Decode(value);
                case 'base64url': return operations.base64UrlDecode(value);
                default: return null;
            }
        }
        function completeMissingScheme(value, scheme) {
            var _a;
            const networkPath = value.startsWith('//');
            const rest = networkPath ? value.slice(2) : value;
            const authority = (_a = rest.split(url_1.urlComponentBoundary, 1)[0]) !== null && _a !== void 0 ? _a : '';
            if (!authority)
                return null;
            if (!networkPath) {
                // In a bare authority, a dotted host or localhost can use a numeric port.
                if (authority.includes('@') || (schemePrefix.test(value) && !bareHostWithPort.test(authority)))
                    return null;
            }
            const target = networkPath ? scheme + ':' + value : scheme + '://' + value;
            const parsed = (0, url_1.parseUrlWithHost)(target);
            return parsed && !/^\.+$/.test(parsed.hostname) ? target : null;
        }
        function validateDeclaredTarget(value, defaultScheme) {
            if (!(0, url_1.isValidRedirectInput)(value)) {
                return null;
            }
            if (httpPrefix.test(value)) {
                return (0, url_1.parseUrlWithHost)(value) ? value : null;
            }
            return defaultScheme === undefined ? null : completeMissingScheme(value, defaultScheme);
        }
        function decodeDeclaredRedirect(value, options) {
            const { decode: steps, defaultScheme } = options;
            const supportedScheme = defaultScheme === undefined || defaultScheme === 'http' || defaultScheme === 'https';
            if (!Array.isArray(steps) || !supportedScheme)
                return null;
            for (const step of steps) {
                const decoded = applyDecodeStep(value, step);
                // Each declared layer can expose raw controls before the target is parsed.
                if (decoded === null || !(0, url_1.isValidRedirectInput)(decoded))
                    return null;
                value = decoded;
            }
            return validateDeclaredTarget(value, defaultScheme);
        }
    });
    define("redirect/declaredRule", ["require", "exports", "redirect/declared", "redirect/url"], function (require, exports, declared_1, url_2) {
        "use strict";
        Object.defineProperty(exports, "__esModule", { value: true });
        exports.compileRedirectRule = compileRedirectRule;
        const ruleFields = ['id', 'match', 'preprocessors', 'replacePattern', 'defaultScheme'];
        const matcherFields = ['regex', 'caseSensitive'];
        const preprocessorFields = ['type', 'inputs'];
        const maxPreprocessors = 16;
        function isRecord(value) {
            return typeof value === 'object' && value !== null && !Array.isArray(value);
        }
        function readOwn(record, key) {
            return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
        }
        function hasOnlyFields(record, fields) {
            return Object.keys(record).every(key => fields.indexOf(key) >= 0);
        }
        function compileMatcher(value) {
            if (!isRecord(value) || !hasOnlyFields(value, matcherFields)) {
                return null;
            }
            const pattern = readOwn(value, 'regex');
            const caseSensitive = readOwn(value, 'caseSensitive');
            const isValidCasing = caseSensitive === undefined || typeof caseSensitive === 'boolean';
            if (typeof pattern !== 'string' || !pattern || !isValidCasing) {
                return null;
            }
            try {
                return { pattern, expression: new RegExp(pattern, caseSensitive === false ? 'i' : '') };
            }
            catch (_a) {
                return null;
            }
        }
        function compileInputs(inputs) {
            if (inputs === 'all') {
                return 'all';
            }
            if (!Array.isArray(inputs)) {
                return null;
            }
            const indexes = new Set();
            for (const index of inputs) {
                if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 1 || indexes.has(index - 1)) {
                    return null;
                }
                // Catalog capture numbers start at one. Match arrays passed to the resolver start at zero.
                indexes.add(index - 1);
            }
            return Array.from(indexes);
        }
        function compilePreprocessors(value) {
            if (value === undefined) {
                return [];
            }
            if (!Array.isArray(value) || value.length > maxPreprocessors) {
                return null;
            }
            const steps = [];
            for (const step of value) {
                if (!isRecord(step) || !hasOnlyFields(step, preprocessorFields)) {
                    return null;
                }
                const transform = (0, declared_1.getRedirectOperation)(readOwn(step, 'type'));
                const inputs = compileInputs(readOwn(step, 'inputs'));
                if (transform === undefined || inputs === null) {
                    return null;
                }
                steps.push({ transform, inputs });
            }
            return steps;
        }
        function compileTemplate(value) {
            const template = value === undefined ? '§1§' : value;
            if (typeof template !== 'string' || !(0, url_2.isValidRedirectInput)(template)) {
                return null;
            }
            const parts = [];
            const placeholders = /§(\d+)§/g;
            let cursor = 0;
            for (let match = placeholders.exec(template); match !== null; match = placeholders.exec(template)) {
                const captureNumber = Number(match[1]);
                if (!Number.isSafeInteger(captureNumber) || captureNumber < 1) {
                    return null;
                }
                parts.push(template.slice(cursor, match.index), { captureIndex: captureNumber - 1 });
                cursor = placeholders.lastIndex;
            }
            parts.push(template.slice(cursor));
            return parts;
        }
        function compileRecipe(rule) {
            const defaultScheme = readOwn(rule, 'defaultScheme');
            if (defaultScheme !== undefined && defaultScheme !== 'http' && defaultScheme !== 'https') {
                return null;
            }
            const preprocessors = compilePreprocessors(readOwn(rule, 'preprocessors'));
            const template = compileTemplate(readOwn(rule, 'replacePattern'));
            return preprocessors === null || template === null ? null : { defaultScheme, preprocessors, template };
        }
        function isSafeCapture(value) {
            // An empty participating group is meaningful when the template supplies the URL structure.
            return typeof value === 'string' && (value === '' || (0, url_2.isValidRedirectInput)(value));
        }
        function applyPreprocessor(captures, step) {
            const indexes = step.inputs === 'all' ? captures.keys() : step.inputs;
            for (const index of indexes) {
                if (index >= captures.length) {
                    return false;
                }
                const capture = captures[index];
                if (capture === undefined) {
                    continue;
                }
                const transformed = step.transform(capture);
                if (transformed === null || !isSafeCapture(transformed)) {
                    return false;
                }
                captures[index] = transformed;
            }
            return true;
        }
        function renderTemplate(parts, captures) {
            let target = '';
            for (const part of parts) {
                if (typeof part === 'string') {
                    target += part;
                    continue;
                }
                const capture = captures[part.captureIndex];
                if (capture === undefined) {
                    return null;
                }
                target += capture;
            }
            return target;
        }
        function resolveTarget(recipe, captures) {
            if (captures.some(capture => capture !== undefined && !isSafeCapture(capture))) {
                return null;
            }
            const processed = [...captures];
            for (const step of recipe.preprocessors) {
                if (!applyPreprocessor(processed, step)) {
                    return null;
                }
            }
            const target = renderTemplate(recipe.template, processed);
            return target === null ? null : (0, declared_1.validateDeclaredTarget)(target, recipe.defaultScheme);
        }
        /** Compile a catalog redirect without retaining mutable input configuration. */
        function compileRedirectRule(input) {
            if (!isRecord(input) || !hasOnlyFields(input, ruleFields)) {
                return null;
            }
            const id = readOwn(input, 'id');
            if (typeof id !== 'string' || !/^[a-z0-9_-]+$/.test(id)) {
                return null;
            }
            const matcher = compileMatcher(readOwn(input, 'match'));
            const recipe = compileRecipe(input);
            if (matcher === null || recipe === null) {
                return null;
            }
            return Object.assign(Object.assign({ id }, matcher), { resolve: captures => resolveTarget(recipe, captures) });
        }
    });
    /*
     * ClearURLs
     * Copyright (c) 2017-2026 Kevin Röbert.
     *
     * This program is free software: you can redistribute it and/or modify
     * it under the terms of the GNU Lesser General Public License as published by
     * the Free Software Foundation, either version 3 of the License, or
     * (at your option) any later version.
     *
     * This program is distributed in the hope that it will be useful,
     * but WITHOUT ANY WARRANTY; without even the implied warranty of
     * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
     * GNU Lesser General Public License for more details.
     *
     * You should have received a copy of the GNU Lesser General Public License
     * along with this program.  If not, see <http://www.gnu.org/licenses/>.
     */
    define("redirect/legacy", ["require", "exports", "redirect/percentEscapes", "redirect/url"], function (require, exports, percentEscapes_2, url_3) {
        "use strict";
        Object.defineProperty(exports, "__esModule", { value: true });
        exports.decodeLegacyRedirect = decodeLegacyRedirect;
        const httpPrefix = /^https?:\/\//i;
        const networkScheme = /^[a-z][a-z\d+.-]*:[/\\]{2}/i;
        const knownScheme = /^(?:https?|about|blob|data|file|ftp|geo|javascript|mailto|sms|tel|urn|ws|wss):/i;
        const incompleteHttpTarget = /^https?(?:-[^/?#\\]*)?$/i;
        const encodedBareQueryWithFF = /^(https?:\/\/[^%/?#\\]+)%3F([a-z\d_.~-]+%FF)%26([a-z\d_.~-]+)%3D([a-z\d_.~-]+)$/i;
        function validateLegacyTarget(value) {
            if (httpPrefix.test(value))
                return (0, url_3.parseUrlWithHost)(value) ? value : null;
            // Incomplete HTTP URLs can resolve relative to the wrapper. Other schemes
            // must not be completed as HTTP authorities.
            if (networkScheme.test(value) || knownScheme.test(value))
                return null;
            const networkPath = value.startsWith('//');
            if (!networkPath && /^[/\\]/.test(value))
                return null;
            const target = (networkPath ? 'http:' : 'http://') + value;
            return (0, url_3.parseUrlWithHost)(target) ? target : null;
        }
        /** Use the published legacy percent-decoding behavior for regex-only rules. */
        function decodeLegacyRedirect(capture) {
            let value = capture;
            while ((0, url_3.isValidRedirectInput)(value) && !incompleteHttpTarget.test(value)) {
                const decoded = (0, percentEscapes_2.decodePercent)(value);
                if (decoded === null) {
                    // The retained bare-query exception restores its delimiters without decoding %FF.
                    const repaired = value.replace(encodedBareQueryWithFF, '$1?$2&$3=$4');
                    return repaired !== value ? validateLegacyTarget(repaired) : null;
                }
                if (decoded === value)
                    return validateLegacyTarget(value);
                value = decoded;
            }
            return null;
        }
    });
    /*
     * ClearURLs
     * Copyright (c) 2017-2026 Kevin Röbert.
     *
     * This program is free software: you can redistribute it and/or modify
     * it under the terms of the GNU Lesser General Public License as published by
     * the Free Software Foundation, either version 3 of the License, or
     * (at your option) any later version.
     *
     * This program is distributed in the hope that it will be useful,
     * but WITHOUT ANY WARRANTY; without even the implied warranty of
     * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
     * GNU Lesser General Public License for more details.
     *
     * You should have received a copy of the GNU Lesser General Public License
     * along with this program.  If not, see <http://www.gnu.org/licenses/>.
     */
    define("decodeRedirectTarget", ["require", "exports", "redirect/declared", "redirect/declaredRule", "redirect/legacy", "redirect/url"], function (require, exports, declared_2, declaredRule_1, legacy_1, url_4) {
        "use strict";
        Object.defineProperty(exports, "__esModule", { value: true });
        exports.compileDeclaredRedirect = compileDeclaredRedirect;
        exports.decodeRedirectTarget = decodeRedirectTarget;
        /** Compile an explicit catalog redirect into a matcher and a target resolver. */
        function compileDeclaredRedirect(rule) {
            return (0, declaredRule_1.compileRedirectRule)(rule);
        }
        /**
         * Decode a redirect capture using the published legacy behavior by default.
         * Options limit decoding to the declared steps and optional scheme completion.
         * An unusable target returns null so the caller can try the next redirect rule.
         */
        function decodeRedirectTarget(capture, options) {
            if (typeof capture !== 'string' || !(0, url_4.isValidRedirectInput)(capture))
                return null;
            if (options === undefined)
                return (0, legacy_1.decodeLegacyRedirect)(capture);
            return options ? (0, declared_2.decodeDeclaredRedirect)(capture, options) : null;
        }
    });

        return modules.get("decodeRedirectTarget");
    })();

    // ##################################################################
    // # Helpers (core_js/tools.js)                                     #
    // ##################################################################

    function ipv4ToNumber(host) {
        const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
        if (!match) return null;
        const parts = match.slice(1).map(Number);
        if (parts.some(part => part > 255)) return null;
        return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
    }

    const LOCAL_RANGES = [
        ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16],
        ['100.64.0.0', 10], ['169.254.0.0', 16], ['127.0.0.1', 32],
    ].map(([base, bits]) => {
        const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
        return {base: (ipv4ToNumber(base) & mask) >>> 0, mask};
    });

    /**
     * Returns true if the url has a local host.
     * @param  {URL} url URL as object
     * @return {boolean}
     */
    function checkLocalURL(url) {
        const host = url.hostname;

        if (host === 'localhost') return true;
        if (!host.match(/^\d/)) return false;

        const address = ipv4ToNumber(host);
        if (address === null) return false;

        return LOCAL_RANGES.some(range => ((address & range.mask) >>> 0) === range.base);
    }

    function extractFragments(url) {
        return new URLHashParams(url);
    }

    function urlWithoutParamsAndHash(url) {
        const newURL = new URL(url);
        newURL.search = "";
        newURL.hash = "";
        return newURL;
    }

    async function sha256(message) {
        const msgUint8 = new TextEncoder().encode(message);
        const hashBuffer = await crypto.subtle.digest('SHA-256', msgUint8);
        const hashArray = Array.from(new Uint8Array(hashBuffer));

        return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
    }

    function isHttpURL(url) {
        return /^https?:/i.test(url);
    }

    // ##################################################################
    // # Core (clearurls.js)                                            #
    // ##################################################################

    const providers = [];

    function getOrDefault(obj, key, defaultValue) {
        if (Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined) {
            return obj[key];
        }

        return defaultValue;
    }

    /**
     * Build a URL from its separate query and fragment components.
     */
    function buildURLFromParts(domain, fields, fragments, hasQuery, hasHash) {
        let url = domain;

        if (hasQuery) url += "?" + fields;
        if (hasHash) url += "#" + fragments;

        return url;
    }

    /**
     * Helper function which remove the tracking fields
     * for each provider given as parameter.
     *
     * @param  {Provider} provider      Provider-Object
     * @param pureUrl                   URL as String
     * @param {boolean} skipBlocking    ignore domain blocking (site was allowed by the user)
     * @return {Object}                 changes, url, redirect and cancel fields
     */
    function removeFieldsFormURL(provider, pureUrl, skipBlocking = false) {
        let url = pureUrl;
        let domain = "";
        let fragments = "";
        let fields = "";
        let rules = provider.getRulePatterns();
        let changes = false;
        let rawRules = provider.getRawRulePatterns();
        let urlObject = new URL(url);

        if (storage.localHostsSkipping && checkLocalURL(urlObject)) {
            return {
                "changes": false,
                "url": url,
                "cancel": false
            };
        }

        /*
        * Expand the url by provider redirections. So no tracking on
        * url redirections form sites to sites.
        */
        const redirectUrl = provider.getRedirection(url);
        if (redirectUrl !== null) {
            return {
                "redirect": true,
                "url": redirectUrl
            };
        }

        if (provider.isCaneling() && storage.domainBlocking && !skipBlocking) {
            return {
                "cancel": true,
                "url": url
            };
        }

        /*
        * Apply raw rules to the URL.
        */
        rawRules.forEach(function (rawRule) {
            let beforeReplace = url;
            url = url.replace(rawRule, "");

            if (beforeReplace !== url) {
                changes = true;
            }
        });

        urlObject = new URL(url);
        // Keep escaped query segments alongside the standard API's decoded names.
        fields = urlObject.search.slice(1);
        // Empty components have delimiters even when their getters return an empty string.
        let hasQuery = fields !== "" || urlObject.href.split("#", 1)[0].endsWith("?");
        const preserveEmptyHash = urlObject.hash === "" && urlObject.href.endsWith("#");
        const rawFields = fields.split("&");
        const originalFieldNames = Array.from(urlObject.searchParams.keys());
        const remainingFieldNames = new Set(originalFieldNames);
        fragments = extractFragments(urlObject);
        domain = urlWithoutParamsAndHash(urlObject).toString();

        /**
         * Only test for matches, if there are fields or fragments that can be cleaned.
         */
        if (originalFieldNames.length > 0 || fragments.size > 0) {
            rules.forEach(fieldPattern => {

                const beforeFieldCount = remainingFieldNames.size;
                if (beforeFieldCount) {
                    for (const field of remainingFieldNames) {
                        if (fieldPattern.test(field)) {
                            remainingFieldNames.delete(field);
                            changes = true;
                        }
                    }
                }
                if (remainingFieldNames.size !== beforeFieldCount) {
                    let fieldIndex = 0;
                    // URLSearchParams skips empty segments; only non-empty entries consume a name.
                    const retainedFields = rawFields.filter(field => field === "" ||
                        remainingFieldNames.has(originalFieldNames[fieldIndex++]));
                    fields = retainedFields.join("&");
                    hasQuery = retainedFields.length > 0;
                }

                const fragmentsChanged = fragments.deleteMatching((fragment, value) => {
                    if (fieldPattern.test(fragment)) return true;
                    // Preserve bare anchors and literal fragment query markers during decoded matching.
                    if (value === null || fragment.startsWith("?")) return false;

                    let decodedFragment;
                    try {
                        decodedFragment = decodeURIComponent(fragment);
                    } catch (error) {
                        return false;
                    }

                    // Do not apply raw encoded rules to an already decoded nested encoding.
                    if (/%[0-9a-f]{2}/i.test(decodedFragment)) return false;
                    // Catalog rules may use the raw %3F spelling for a decoded leading '?'.
                    return fieldPattern.test(decodedFragment) ||
                        fieldPattern.test(decodedFragment.replace(/^\?/, "%3F"));
                });
                if (fragmentsChanged) {
                    changes = true;
                }
            });

            url = buildURLFromParts(domain, fields, fragments.toString(), hasQuery,
                fragments.size > 0 || preserveEmptyHash);
        }

        return {
            "changes": changes,
            "url": changes ? url : pureUrl
        };
    }

    /** Compile explicit redirects first so they shadow identical legacy patterns. */
    function compileRedirections(legacyRules, explicitRules) {
        const compiled = [];
        const legacyPatternsToSkip = new Set();
        const explicitIds = new Set();

        if (Array.isArray(explicitRules)) {
            for (const rule of explicitRules) {
                const redirect = compileDeclaredRedirect(rule);
                if (!redirect || explicitIds.has(redirect.id)) continue;

                explicitIds.add(redirect.id);
                legacyPatternsToSkip.add(redirect.pattern);
                compiled.push(redirect);
            }
        }
        if (Array.isArray(legacyRules)) {
            for (const pattern of legacyRules) {
                if (typeof pattern !== "string" || !pattern || legacyPatternsToSkip.has(pattern)) continue;

                let expression;
                try {
                    expression = new RegExp(pattern, "i");
                } catch (error) {
                    continue;
                }
                legacyPatternsToSkip.add(pattern);
                compiled.push({
                    expression,
                    resolve: ([target]) => target ? decodeRedirectTarget(target) : null
                });
            }
        }
        return compiled;
    }

    /**
     * Provider of the rules catalog.
     *
     * @param {String} _name                Provider name
     * @param {boolean} _completeProvider   Set URL Pattern as rule
     */
    function Provider(_name, _completeProvider = false) {
        let name = _name;
        let urlPattern;
        let enabled_rules = Object.create(null);
        let enabled_exceptions = Object.create(null);
        let canceling = _completeProvider;
        let redirections = [];
        let enabled_rawRules = Object.create(null);
        let enabled_referralMarketing = Object.create(null);
        let methods = [];

        if (_completeProvider) {
            enabled_rules[".*"] = true;
        }

        this.getName = function () {
            return name;
        };

        this.setURLPattern = function (urlPatterns) {
            urlPattern = new RegExp(urlPatterns, "i");
        };

        this.isCaneling = function () {
            return canceling;
        };

        this.matchURL = function (url) {
            return urlPattern.test(url) && !(this.matchException(url));
        };

        this.addRule = function (rule) {
            enabled_rules[rule] = true;
        };

        this.getRules = function () {
            if (!storage.referralMarketing) {
                return Object.keys(Object.assign(Object.create(null), enabled_rules, enabled_referralMarketing));
            }

            return Object.keys(enabled_rules);
        };

        this.addRawRule = function (rule) {
            enabled_rawRules[rule] = true;
        };

        this.getRawRules = function () {
            return Object.keys(enabled_rawRules);
        };

        let rulePatterns = null;
        let rulePatternsReferral = null;
        let rawRulePatterns = null;
        let exceptionPatterns = null;

        this.getRulePatterns = function () {
            if (rulePatternsReferral !== storage.referralMarketing) {
                rulePatterns = this.getRules().map(rule => new RegExp("^" + rule + "$", "i"));
                rulePatternsReferral = storage.referralMarketing;
            }
            return rulePatterns;
        };

        this.getRawRulePatterns = function () {
            if (rawRulePatterns === null) {
                rawRulePatterns = this.getRawRules().map(rule => new RegExp(rule, "gi"));
            }
            return rawRulePatterns;
        };

        this.addReferralMarketing = function (rule) {
            enabled_referralMarketing[rule] = true;
        };

        this.addException = function (exception) {
            enabled_exceptions[exception] = true;
        };

        this.addMethod = function (method) {
            if (methods.indexOf(method) === -1) {
                methods.push(method);
            }
        };

        this.matchMethod = function (method) {
            if (!methods.length) return true;
            return methods.indexOf(method) > -1;
        };

        this.matchException = function (url) {
            //Add the site blocked alert to every exception
            if (url === siteBlockedAlert) return true;

            if (exceptionPatterns === null) {
                exceptionPatterns = Object.keys(enabled_exceptions).map(exception => new RegExp(exception, "i"));
            }

            return exceptionPatterns.some(exception => exception.test(url));
        };

        this.setRedirections = function (legacyRules, explicitRules) {
            redirections = compileRedirections(legacyRules, explicitRules);
        };

        /**
         * Return the decoded target of the first matching redirection.
         *
         * @return {string|null}
         */
        this.getRedirection = function (url) {
            for (const {expression, resolve} of redirections) {
                const match = expression.exec(url);
                if (!match) continue;

                const redirectUrl = resolve(match.slice(1));
                if (redirectUrl !== null) return redirectUrl;
            }

            return null;
        };
    }

    /**
     * Initialize the providers form the JSON object.
     */
    function createProviders(data) {
        providers.length = 0;
        const prvKeys = Object.keys(data.providers);

        for (let p = 0; p < prvKeys.length; p++) {
            const providerData = data.providers[prvKeys[p]];
            const provider = new Provider(prvKeys[p], getOrDefault(providerData, 'completeProvider', false));

            provider.setURLPattern(getOrDefault(providerData, 'urlPattern', ''));
            getOrDefault(providerData, 'rules', []).forEach(rule => provider.addRule(rule));
            getOrDefault(providerData, 'rawRules', []).forEach(rule => provider.addRawRule(rule));
            getOrDefault(providerData, 'referralMarketing', []).forEach(rule => provider.addReferralMarketing(rule));
            getOrDefault(providerData, 'exceptions', []).forEach(exception => provider.addException(exception));
            provider.setRedirections(
                getOrDefault(providerData, 'redirections', []),
                getOrDefault(providerData, 'redirectRules', [])
            );
            getOrDefault(providerData, 'methods', []).forEach(method => provider.addMethod(method));

            providers.push(provider);
        }
    }

    /**
     * Cleans given URLs. Also do automatic redirection. (core_js/pureCleaning.js)
     *
     * @param  {String} url     url as string
     * @return {String}         cleaned URL
     */
    function pureCleaning(url) {
        let before = url;
        let after = url;

        try {
            do {
                before = after;
                after = _cleaning(before);
            } while (after !== before); // do recursive cleaning
        } catch (error) {
            console.debug('[ClearURLs] Could not clean URL', url, error);
            return url;
        }

        return after;
    }

    function _cleaning(url) {
        let cleanURL = url;

        for (let i = 0; i < providers.length; i++) {
            let result = {
                "changes": false,
                "url": "",
                "redirect": false,
                "cancel": false
            };

            if (providers[i].matchURL(cleanURL)) {
                result = removeFieldsFormURL(providers[i], cleanURL);
                cleanURL = result.url;
            }

            if (result.redirect) {
                return result.url;
            }
        }

        return cleanURL;
    }

    /**
     * Equivalent of the add-on's webRequest handler for a single request.
     * Returns {type: 'none' | 'clean' | 'redirect' | 'block', url}.
     */
    function checkRequest(url, method = 'GET', skipBlocking = false) {
        for (let i = 0; i < providers.length; i++) {
            if (!providers[i].matchMethod(method)) continue;
            if (!providers[i].matchURL(url)) continue;

            const result = removeFieldsFormURL(providers[i], url, skipBlocking);

            if (result.redirect) return {type: 'redirect', url: result.url};
            if (result.cancel) return {type: 'block', url: url};
            if (result.changes) return {type: 'clean', url: result.url};
        }

        return {type: 'none', url: url};
    }

    /**
     * Follows the add-on's request handling until the URL is stable,
     * like the browser would do with the redirects returned by the add-on.
     */
    function resolveRequest(url, method = 'GET') {
        let current = url;

        try {
            for (let i = 0; i < MAX_CLEANING_ROUNDS; i++) {
                const result = checkRequest(current, method);
                if (result.type === 'none') break;
                if (result.type === 'block') return {block: true, url: current};
                current = result.url;
            }
        } catch (error) {
            console.debug('[ClearURLs] Could not check request', url, error);
            return {block: false, url: url};
        }

        return {block: false, url: current};
    }

    // ##################################################################
    // # Rules loading & updating (core_js/storage.js, clearurls.js)    #
    // ##################################################################

    function loadRules() {
        const candidates = [
            () => GM_getValue('rulesData', ''),
            () => GM_getResourceText('rules'),
        ];

        for (const candidate of candidates) {
            try {
                const text = candidate();
                if (!text) continue;
                const data = JSON.parse(text);
                if (data && data.providers) return data;
            } catch (error) {
                console.warn('[ClearURLs] Could not load rules', error);
            }
        }

        return null;
    }

    function download(url) {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url: url,
                nocache: true,
                timeout: 30000,
                onload: response => {
                    if (response.status === 200 && response.responseText) {
                        resolve(response.responseText.trim());
                    } else {
                        reject(new Error('HTTP status ' + response.status + ' for ' + url));
                    }
                },
                onerror: () => reject(new Error('Network error for ' + url)),
                ontimeout: () => reject(new Error('Timeout for ' + url)),
            });
        });
    }

    /**
     * Get the hash of the rule file. If it differs from the local hash,
     * download the new rules and verify them against the hash.
     */
    async function updateRules(force = false) {
        if (!force && Date.now() - GM_getValue('lastUpdateCheck', 0) < UPDATE_INTERVAL) return 'skipped';
        // SubtleCrypto is only available in secure contexts; try again on an https page.
        if (!window.crypto || !crypto.subtle) return 'skipped';

        GM_setValue('lastUpdateCheck', Date.now());

        const remoteHash = await download(HASH_URL);
        if (!remoteHash) throw new Error('The given hash was empty.');
        if (remoteHash === GM_getValue('rulesHash', '') && GM_getValue('rulesData', '')) return 'current';

        const data = await download(RULES_URL);
        const dataHash = await sha256(data);
        if (dataHash !== remoteHash) {
            throw new Error('The hash does not match. Expected `' + remoteHash + '` got `' + dataHash + '`');
        }

        if (!JSON.parse(data).providers) throw new Error('The downloaded rules are invalid.');

        GM_setValue('rulesData', data);
        GM_setValue('rulesHash', remoteHash);
        return 'updated';
    }

    async function updateRulesAndSaveStatus(force = false) {
        try {
            const status = await updateRules(force);
            if (status !== 'skipped') {
                GM_setValue('lastUpdateSuccess', Date.now());
                GM_setValue('lastUpdateError', '');
            }
            return status;
        } catch (error) {
            GM_setValue('lastUpdateError', error.message);
            throw error;
        }
    }

    // ##################################################################
    // # Page integration                                               #
    // ##################################################################

    function isBlockedSiteAllowed() {
        try {
            return pageWindow.sessionStorage.getItem(ALLOW_BLOCKED_KEY) === '1';
        } catch (error) {
            return false;
        }
    }

    function element(tag, text, style) {
        const node = document.createElement(tag);
        if (text) node.textContent = text;
        if (style) node.style.cssText = style;
        return node;
    }

    /**
     * Replacement for html/siteBlockedAlert.html.
     */
    function showBlockedPage(url) {
        window.stop();

        let root = document.documentElement;
        if (!root) {
            root = document.createElement('html');
            document.appendChild(root);
        }
        root.replaceChildren();

        if (!isTopFrame) return;

        const head = element('head');
        head.append(element('title', 'This site was blocked by ClearURLs'));

        const body = element('body', null,
            'margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;' +
            'background:#333;color:#fff;font-family:system-ui,sans-serif;text-align:center;');
        const box = element('div', null, 'max-width:720px;padding:2em;');
        const title = element('h1', 'This site was blocked by ClearURLs', 'color:#f72d04;');
        const text = element('p', 'This site was blocked by ClearURLs, because it is identified as an ' +
            'advertising and/or tracking service. To visit this site, you can allow it for this tab ' +
            'or disable domain blocking in the userscript menu.', 'line-height:1.5;');
        const source = element('p', url, 'word-break:break-all;color:#bbb;font-size:0.9em;');
        const button = element('button', 'Visit page',
            'background:#ffc107;color:#000;border:0;border-radius:4px;padding:0.6em 1.2em;' +
            'font-size:1em;cursor:pointer;');
        button.addEventListener('click', () => {
            try {
                pageWindow.sessionStorage.setItem(ALLOW_BLOCKED_KEY, '1');
            } catch (error) {
                storage.domainBlocking = false;
                GM_setValue('settings', storage);
            }
            location.reload();
        });

        box.append(title, text, source, button);
        body.append(box);
        root.append(head, body);
    }

    /**
     * Clean the URL of the current document before any page script runs.
     * @return {boolean} true if the page is being replaced
     */
    function cleanCurrentPage() {
        const href = location.href;
        if (!isHttpURL(href)) return false;

        const skipBlocking = isBlockedSiteAllowed();
        let current = href;

        try {
            for (let i = 0; i < MAX_CLEANING_ROUNDS; i++) {
                const result = checkRequest(current, 'GET', skipBlocking);
                if (result.type === 'none') break;

                if (result.type === 'block') {
                    showBlockedPage(current);
                    return true;
                }

                if (result.type === 'redirect') {
                    window.stop();
                    location.replace(result.url);
                    return true;
                }

                current = result.url;
            }
        } catch (error) {
            console.debug('[ClearURLs] Could not clean page URL', error);
            return false;
        }

        if (current !== href) {
            try {
                originalReplaceState.call(pageWindow.history, pageWindow.history.state, '', current);
            } catch (error) {
                window.stop();
                location.replace(current);
                return true;
            }
        }

        return false;
    }

    const originalReplaceState = pageWindow.History.prototype.replaceState;

    /**
     * Replacement for core_js/historyListener.js: clean URLs that are
     * pushed to the history stack.
     */
    function installHistoryListener() {
        function historyCleaner() {
            const urlBefore = location.href;
            if (!isHttpURL(urlBefore)) return;

            const urlAfter = pureCleaning(urlBefore);
            if (urlBefore !== urlAfter) {
                try {
                    originalReplaceState.call(pageWindow.history, pageWindow.history.state, '', urlAfter);
                } catch (error) {
                    console.debug('[ClearURLs] Could not clean history entry', error);
                }
            }
        }

        const prototype = pageWindow.History.prototype;
        for (const name of ['pushState', 'replaceState']) {
            const original = prototype[name];
            prototype[name] = function () {
                const result = original.apply(this, arguments);
                historyCleaner();
                return result;
            };
        }
    }

    /**
     * Replacement for the "copy link" context menu and the webRequest cleaning of
     * navigations: links are cleaned right before the user interacts with them.
     */
    function installLinkCleaner() {
        function cleanLink(event) {
            const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target];

            for (const node of path) {
                if (!node || (node.localName !== 'a' && node.localName !== 'area')) continue;
                if (typeof node.href !== 'string') continue;

                if (storage.pingBlocking && node.hasAttribute('ping')) {
                    node.removeAttribute('ping');
                }

                const href = node.href;
                if (!storage.linkCleaning || !isHttpURL(href)) return;

                const cleaned = pureCleaning(href);
                if (cleaned !== href) {
                    node.href = cleaned;
                }
                return;
            }
        }

        const options = {capture: true, passive: true};
        for (const type of ['mouseover', 'pointerdown', 'mousedown', 'touchstart', 'focusin',
            'contextmenu', 'click', 'auxclick', 'dragstart']) {
            window.addEventListener(type, cleanLink, options);
        }
    }

    /**
     * Blocks hyperlink auditing (<a ping> is handled in the link cleaner).
     */
    function installPingBlocking() {
        const navigatorPrototype = pageWindow.Navigator && pageWindow.Navigator.prototype;
        if (navigatorPrototype && typeof navigatorPrototype.sendBeacon === 'function') {
            navigatorPrototype.sendBeacon = function () {
                return true;
            };
        }
    }

    /**
     * Replacement for the webRequest cleaning of fetch() and XMLHttpRequest.
     */
    function installRequestCleaning() {
        const originalFetch = pageWindow.fetch;
        if (typeof originalFetch === 'function') {
            pageWindow.fetch = function (input, init) {
                try {
                    const isRequest = pageWindow.Request && input instanceof pageWindow.Request;
                    const url = new URL(isRequest ? input.url : String(input), location.href).href;

                    if (isHttpURL(url)) {
                        const method = String((init && init.method) || (isRequest ? input.method : 'GET')).toUpperCase();
                        const result = resolveRequest(url, method);

                        if (result.block) {
                            return pageWindow.Promise.reject(new pageWindow.TypeError('Failed to fetch'));
                        }
                        if (result.url !== url) {
                            input = isRequest ? new pageWindow.Request(result.url, input) : result.url;
                        }
                    }
                } catch (error) {
                    console.debug('[ClearURLs] Could not clean fetch request', error);
                }

                return originalFetch.call(pageWindow, input, init);
            };
        }

        const xhrPrototype = pageWindow.XMLHttpRequest && pageWindow.XMLHttpRequest.prototype;
        if (xhrPrototype) {
            const originalOpen = xhrPrototype.open;
            xhrPrototype.open = function (method, url) {
                const args = Array.prototype.slice.call(arguments);

                try {
                    const absolute = new URL(String(url), location.href).href;
                    if (isHttpURL(absolute)) {
                        const result = resolveRequest(absolute, String(method).toUpperCase());
                        if (result.block) {
                            args[1] = siteBlockedAlert;
                        } else if (result.url !== absolute) {
                            args[1] = result.url;
                        }
                    }
                } catch (error) {
                    console.debug('[ClearURLs] Could not clean XHR request', error);
                }

                return originalOpen.apply(this, args);
            };
        }

        installElementCleaning();
    }

    const URL_PROPERTIES = [
        ['HTMLImageElement', 'src'],
        ['HTMLScriptElement', 'src'],
        ['HTMLIFrameElement', 'src', true],
        ['HTMLFrameElement', 'src', true],
        ['HTMLLinkElement', 'href'],
        ['HTMLSourceElement', 'src'],
        ['HTMLMediaElement', 'src'],
        ['HTMLEmbedElement', 'src'],
        ['HTMLObjectElement', 'data'],
    ];

    const elementResults = new Map();

    function cleanElementURL(value, isFrame) {
        try {
            const url = new URL(String(value), document.baseURI).href;
            if (!isHttpURL(url)) return value;

            let result = elementResults.get(url);
            if (result === undefined) {
                result = resolveRequest(url);
                if (elementResults.size > 2000) elementResults.clear();
                elementResults.set(url, result);
            }
            if (result.block) return isFrame ? 'about:blank' : 'data:,';
            return result.url !== url ? result.url : value;
        } catch (error) {
            return value;
        }
    }

    /**
     * Replacement for the webRequest cleaning of images, scripts, frames and other
     * files that page scripts add.
     */
    function installElementCleaning() {
        const hooked = [];

        for (const [name, property, isFrame] of URL_PROPERTIES) {
            const constructor = pageWindow[name];
            if (!constructor) continue;

            const descriptor = Object.getOwnPropertyDescriptor(constructor.prototype, property);
            if (!descriptor || !descriptor.set || !descriptor.configurable) continue;

            Object.defineProperty(constructor.prototype, property, Object.assign({}, descriptor, {
                set(value) {
                    descriptor.set.call(this, cleanElementURL(value, isFrame));
                }
            }));
            hooked.push([constructor, property, isFrame]);
        }

        const elementPrototype = pageWindow.Element.prototype;
        const originalSetAttribute = elementPrototype.setAttribute;
        elementPrototype.setAttribute = function (name, value) {
            const attribute = String(name).toLowerCase();

            for (const [constructor, property, isFrame] of hooked) {
                if (attribute === property && this instanceof constructor) {
                    value = cleanElementURL(value, isFrame);
                    break;
                }
            }

            return originalSetAttribute.call(this, name, value);
        };

        const selector = hooked.map(([constructor, property]) => {
            const tag = {HTMLImageElement: 'img', HTMLScriptElement: 'script', HTMLIFrameElement: 'iframe',
                HTMLFrameElement: 'frame', HTMLLinkElement: 'link', HTMLSourceElement: 'source',
                HTMLMediaElement: 'video,audio', HTMLEmbedElement: 'embed', HTMLObjectElement: 'object'}[constructor.name];
            return tag ? tag.split(',').map(t => t + '[' + property + ']').join(',') : '';
        }).filter(Boolean).join(',');

        const cleanNode = node => {
            for (const [constructor, property, isFrame] of hooked) {
                if (!(node instanceof constructor)) continue;
                const value = node.getAttribute(property);
                if (value === null) return false;
                const cleaned = cleanElementURL(value, isFrame);
                if (cleaned === value) return false;
                originalSetAttribute.call(node, property, cleaned);
                return true;
            }
            return false;
        };

        // Images start loading while HTML is parsed, so clean URLs inside HTML strings first.
        const cleanHTML = html => {
            if (typeof html !== 'string' || !/(?:src|href|data)\s*=/i.test(html)) return html;
            // A template would drop these tags and change the page structure.
            if (/<(?:html|head|body)[\s>]/i.test(html)) return html;

            const template = document.createElement('template');
            originalInnerHTML.set.call(template, html);
            let changed = false;
            template.content.querySelectorAll(selector).forEach(node => {
                if (cleanNode(node)) changed = true;
            });
            return changed ? originalInnerHTML.get.call(template) : html;
        };

        const originalInnerHTML = Object.getOwnPropertyDescriptor(pageWindow.Element.prototype, 'innerHTML');
        for (const property of ['innerHTML', 'outerHTML']) {
            const descriptor = Object.getOwnPropertyDescriptor(elementPrototype, property);
            if (!descriptor || !descriptor.set || !descriptor.configurable) continue;
            Object.defineProperty(elementPrototype, property, Object.assign({}, descriptor, {
                set(value) {
                    descriptor.set.call(this, cleanHTML(value));
                }
            }));
        }

        const originalInsertAdjacentHTML = elementPrototype.insertAdjacentHTML;
        elementPrototype.insertAdjacentHTML = function (position, html) {
            return originalInsertAdjacentHTML.call(this, position, cleanHTML(html));
        };

        const rangePrototype = pageWindow.Range && pageWindow.Range.prototype;
        if (rangePrototype && rangePrototype.createContextualFragment) {
            const originalCreateContextualFragment = rangePrototype.createContextualFragment;
            rangePrototype.createContextualFragment = function (html) {
                return originalCreateContextualFragment.call(this, cleanHTML(html));
            };
        }

        const documentPrototype = pageWindow.Document.prototype;
        for (const name of ['write', 'writeln']) {
            const original = documentPrototype[name];
            documentPrototype[name] = function () {
                return original.apply(this, Array.prototype.map.call(arguments, cleanHTML));
            };
        }
    }

    /**
     * Replacement for the webRequest cleaning of navigations started by the page,
     * for example location.href, form submits or meta refresh.
     */
    function installNavigationCleaning() {
        const navigation = pageWindow.navigation || window.navigation;
        if (!navigation || typeof navigation.addEventListener !== 'function') return;

        navigation.addEventListener('navigate', event => {
            if (!event.cancelable || event.destination.sameDocument || event.formData || event.downloadRequest) return;
            if (event.navigationType !== 'push' && event.navigationType !== 'replace') return;

            const url = event.destination.url;
            if (!isHttpURL(url)) return;

            const result = resolveRequest(url);
            if (result.block || result.url === url) return;

            event.preventDefault();
            const next = navigation.navigate(result.url, {history: event.navigationType});
            next.committed.catch(() => {});
            next.finished.catch(() => {});
        });
    }

    /**
     * Port of core_js/google_link_fix.js
     */
    function googleLinkFix() {
        const host = location.hostname;
        const path = location.pathname;
        const isGoogleSearch = /^(?:www|encrypted)\.google\.(?:[a-z]{2,3}|com?\.[a-z]{2})$/.test(host) ||
            host === 'ipv6.google.com';
        if (!isGoogleSearch || !(path === '/' || path.startsWith('/search') || path.startsWith('/webhp'))) return;

        try {
            const rwtDescriptor = Object.getOwnPropertyDescriptor(pageWindow, 'rwt');
            if (!('rwt' in pageWindow) || (rwtDescriptor && rwtDescriptor.configurable)) {
                Object.defineProperty(pageWindow, 'rwt', {
                    configurable: false,
                    writable: false,
                    value: function () {
                        return true;
                    }
                });
            }
        } catch (error) {
            console.debug('[ClearURLs] Failed to hook rwt property', error);
        }

        removeAttributeOnHover('data-cthref');
    }

    /**
     * Port of core_js/yandex_link_fix.js
     */
    function yandexLinkFix() {
        if (!/(?:^|\.)(?:yandex\.ru|yandex\.com|ya\.ru)$/.test(location.hostname)) return;

        try {
            Object.defineProperty(pageWindow, '_borschik', {
                value: function () {
                    return false;
                },
                writable: false,
                configurable: false
            });
        } catch (error) {
            console.debug('[ClearURLs] Failed to hook _borschik property', error);
        }

        removeAttributeOnHover('data-counter');
    }

    function removeAttributeOnHover(attribute) {
        document.addEventListener('mouseover', function (event) {
            let a = event.target, depth = 1;

            while (a && a.tagName !== 'A' && depth-- > 0) {
                a = a.parentNode;
            }

            if (a && a.tagName === 'A') {
                a.removeAttribute(attribute);
            }
        }, true);
    }

    // ##################################################################
    // # Menu (replacement for the popup and settings page)             #
    // ##################################################################

    const MENU_SETTINGS = [
        ['globalStatus', 'ClearURLs enabled'],
        ['domainBlocking', 'Block tracking domains'],
        ['referralMarketing', 'Allow referral marketing'],
        ['localHostsSkipping', 'Skip local hosts'],
        ['pingBlocking', 'Block hyperlink auditing (ping/beacon)'],
        ['historyListenerEnabled', 'Clean URLs pushed to history'],
        ['linkCleaning', 'Clean links and page navigations'],
        ['requestCleaning', 'Clean page requests (fetch, XHR, images, scripts, frames)'],
    ];

    function registerMenu() {
        if (!isTopFrame || typeof GM_registerMenuCommand !== 'function') return;

        for (const [key, label] of MENU_SETTINGS) {
            GM_registerMenuCommand((storage[key] ? '✅ ' : '❌ ') + label, () => {
                storage[key] = !storage[key];
                GM_setValue('settings', storage);
                location.reload();
            });
        }

        GM_registerMenuCommand('ℹ️ Status', () => {
            const lastSuccess = GM_getValue('lastUpdateSuccess', 0);
            const lastError = GM_getValue('lastUpdateError', '');
            alert('ClearURLs\n\n' +
                'Enabled: ' + (storage.globalStatus ? 'yes' : 'no') + '\n' +
                'Rule providers loaded: ' + providers.length + '\n' +
                'Last successful rules update: ' + (lastSuccess ? new Date(lastSuccess).toLocaleString() : 'never') + '\n' +
                (lastError ? 'Last update failed: ' + lastError + '\n' : '') +
                'Current address: ' + location.href);
        });

        GM_registerMenuCommand('🧹 Clean a URL…', () => {
            const input = prompt('URL to clean:');
            if (!input) return;

            const cleaned = pureCleaning(input.trim());
            prompt('Cleaned URL:', cleaned);
        });

        GM_registerMenuCommand('🔄 Update rules now', () => {
            updateRulesAndSaveStatus(true).then(status => {
                alert(status === 'updated' ? 'ClearURLs rules were updated.'
                    : status === 'current' ? 'ClearURLs rules are already up to date.'
                        : 'Rules can only be updated from an https page.');
            }).catch(error => alert('ClearURLs rules update failed: ' + error.message));
        });
    }

    // ##################################################################
    // # Start                                                          #
    // ##################################################################

    function start() {
        registerMenu();

        const data = loadRules();
        if (data) {
            createProviders(data);
            if (isTopFrame) console.info('[ClearURLs] userscript active with ' + providers.length + ' rule providers');
        } else {
            console.error('[ClearURLs] No rules available, trying to download them.');
        }

        if (isTopFrame) {
            updateRulesAndSaveStatus(!data).catch(error => {
                console.error('[ClearURLs]: Could not update the rules due to the following error: ', error);
            });
        }

        if (!storage.globalStatus || !data) return;

        if (cleanCurrentPage()) return;

        if (storage.historyListenerEnabled) installHistoryListener();
        if (storage.pingBlocking) installPingBlocking();
        if (storage.requestCleaning) installRequestCleaning();
        if (storage.linkCleaning) installNavigationCleaning();
        installLinkCleaner();
        googleLinkFix();
        yandexLinkFix();
    }

    start();
})();
