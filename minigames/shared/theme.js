/**
 * Minigame pages run outside the SPA, so settings.js is not loaded here.
 * settings.js saves a small snapshot of the active theme to localStorage
 * (key usertypo_mg_theme); this applies it: palette as the same --theme-*
 * CSS variables the site uses, the user's font, and the site background
 * image, so the game floats on the same background as the rest of the site.
 *
 * Exposes window.usertypoGameTheme (the resolved palette).
 */
(function () {
    'use strict';

    var ABYSS = {
        bgMain: '#000000', bgSecondary: '#444444', textPrimary: '#cccccc', textMuted: '#777777',
        accentPrimary: '#ffffff', accentHover: '#dddddd', error: '#ff4444',
        onPrimary: '#3a3a3a', fgStrong: '#ffffff', isLight: false, font: 'JetBrains Mono', bg: null,
    };
    var CRITICAL_FONTS = {
        'Inter': 'Inter:wght@400;600;700;900',
        'Space Grotesk': 'Space+Grotesk:wght@400;600;700',
        'JetBrains Mono': 'JetBrains+Mono:wght@400;700',
        'Roboto Mono': 'Roboto+Mono:wght@400;700',
    };

    function read(key) {
        try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { return null; }
    }

    function isHex(v) { return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v); }

    function rgb(hex) {
        var h = String(hex).replace('#', '');
        return parseInt(h.slice(0, 2), 16) + ', ' + parseInt(h.slice(2, 4), 16) + ', ' + parseInt(h.slice(4, 6), 16);
    }

    var snap = read('usertypo_mg_theme') || {};
    var t = {};
    Object.keys(ABYSS).forEach(function (k) {
        var v = snap[k];
        if (k === 'isLight') t[k] = typeof v === 'boolean' ? v : ABYSS[k];
        else if (k === 'font') t[k] = typeof v === 'string' && v ? v : ABYSS[k];
        else if (k === 'bg') t[k] = v && typeof v === 'object' ? v : null;
        else t[k] = isHex(v) ? v : ABYSS[k];
    });

    var root = document.documentElement;
    var vars = {
        '--theme-primary': t.accentPrimary,
        '--theme-primary-rgb': rgb(t.accentPrimary),
        '--theme-primary-hover': t.accentHover,
        '--theme-bg': t.bgMain,
        '--theme-bg-rgb': rgb(t.bgMain),
        '--theme-bg-secondary': t.bgSecondary,
        '--theme-bg-secondary-rgb': rgb(t.bgSecondary),
        '--theme-menu-bg': 'rgba(' + rgb(t.bgSecondary) + ', 0.4)',
        '--theme-text': t.textPrimary,
        '--theme-text-rgb': rgb(t.textPrimary),
        '--theme-text-muted': t.textMuted,
        '--theme-error': t.error,
        '--theme-error-rgb': rgb(t.error),
        '--theme-on-primary': t.onPrimary,
        '--theme-fg-strong': t.fgStrong,
        '--theme-font': "'" + t.font.replace(/'/g, '') + "', monospace",
    };
    Object.keys(vars).forEach(function (k) { root.style.setProperty(k, vars[k]); });
    root.style.backgroundColor = t.bgMain;
    root.style.colorScheme = t.isLight ? 'light' : 'dark';

    // ── Font ──
    var fontQuery = CRITICAL_FONTS[t.font];
    if (fontQuery) {
        var link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = 'https://fonts.googleapis.com/css2?family=' + fontQuery + '&display=swap';
        document.head.appendChild(link);
    } else if (typeof window.usertypoEnsureFontLoaded === 'function') {
        window.usertypoEnsureFontLoaded(t.font); // js/fonts.js knows the optional families
    }

    // ── Background image (same layout rules as settings.js applyThemeBackgroundImage) ──
    function resolveBg() {
        var bg = t.bg;
        if (!bg) return null;
        if (bg.url) return bg;
        if (!bg.inSettings) return null;
        var s = read('usertypo_settings');
        var lf = (s && s.lookFeel) || {};
        var name = snap.name || '';
        var raw = null;
        if (name.indexOf('custom:') === 0) {
            var preset = Array.isArray(lf.customPresets) ? lf.customPresets[parseInt(name.slice(7), 10)] : null;
            raw = preset && preset.bgImage;
        } else if (name === 'custom') {
            raw = lf.customTheme && lf.customTheme.bgImage;
        } else {
            raw = lf.themeBgImages && lf.themeBgImages[name];
        }
        return raw && raw.url ? Object.assign({}, bg, { url: raw.url }) : null;
    }

    function absolute(url) {
        if (/^(https?:|data:|blob:|\/)/i.test(url)) return url;
        return '/' + url.replace(/^\.\//, '');
    }

    function mountBackground() {
        var bg = resolveBg();
        if (!bg) return;
        var layer = document.createElement('div');
        layer.className = 'mg-bg';
        layer.setAttribute('aria-hidden', 'true');
        var img = document.createElement('img');
        img.alt = '';
        img.draggable = false;
        img.decoding = 'async';
        var zoom = Math.max(1, Math.min(3, Number(bg.zoom) || 1));
        var opacity = Math.max(0.05, Math.min(1, Number(bg.opacity) || 0.75));
        var ox = Number.isFinite(Number(bg.offsetX)) ? Math.max(0, Math.min(1, Number(bg.offsetX))) : 0.5;
        var oy = Number.isFinite(Number(bg.offsetY)) ? Math.max(0, Math.min(1, Number(bg.offsetY))) : 0.5;
        function layout() {
            var vw = window.innerWidth || 1;
            var vh = window.innerHeight || 1;
            var nw = img.naturalWidth || 1;
            var nh = img.naturalHeight || 1;
            var cover = Math.max(vw / nw, vh / nh);
            var dw = nw * cover * zoom;
            var dh = nh * cover * zoom;
            var maxX = Math.max(0, (dw - vw) / 2);
            var maxY = Math.max(0, (dh - vh) / 2);
            img.style.width = dw + 'px';
            img.style.height = dh + 'px';
            img.style.left = ((vw - dw) / 2 + (maxX ? ox * 2 * maxX - maxX : 0)) + 'px';
            img.style.top = ((vh - dh) / 2 + (maxY ? oy * 2 * maxY - maxY : 0)) + 'px';
            img.style.opacity = String(opacity);
        }
        img.onload = layout;
        img.src = absolute(bg.url);
        layer.appendChild(img);
        document.body.insertBefore(layer, document.body.firstChild);
        window.addEventListener('resize', layout, { passive: true });
    }

    if (document.body) mountBackground();
    else document.addEventListener('DOMContentLoaded', mountBackground);

    window.usertypoGameTheme = t;
})();
