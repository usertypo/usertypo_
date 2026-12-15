/**
 * Level-locked features.
 * Public API: window.usertypoUnlocks
 *
 * One table (RULES) says which level unlocks each setting / value; level null means
 * "unlocks at a later level" (not given at any level yet). LEVEL_REWARDS lists what the
 * level-up screen shows for each level reached; coins come from coinsForLevel(). Admins have everything unlocked. Guests count as level 1.
 *
 * "known" is true only once the real state is loaded (guest confirmed, or signed in
 * with both progression and profile loaded). settings.js resets locked settings to
 * their defaults only when known, so a slow load never wipes a high-level user's choices.
 */
(function () {
    var CACHE_KEY = 'usertypo:unlockState';
    var LATER = null;

    // Level = the level you reach. Finishing level 1 takes you to level 2, so "level 1
    // rewards" are LEVEL_REWARDS[2]. LATER (null) = not given at any level yet.
    var RULES = {
        tapeMode: { label: 'Tape mode', level: 6 },
        // TEMPORARY (minigames-only launch): click sounds and the first pack are open from level 1
        // (were level 2).
        clickSounds: { label: 'Click sounds', level: 1 },
        soundPack: {
            label: 'Sound packs', level: LATER, values: {
                'Steelseries Apex Pro V2': 1,
                'Lincoln Typewriter': 3,
                'Typewriter 1.0 Beta': 3,
                'Razer Green Blackwidow Elite': 5,
                'Tealios V2 on PBT': 6,
                'Cherry MX Speed Silver': 9,
                'NK Cream': 10,
                'Gateron Browns - Revolt': 11,
            },
        },
        font: {
            label: 'Fonts', level: LATER, values: {
                'JetBrains Mono': 1,
                'Roboto Mono': 2, 'Roboto': 2,
                'Ubuntu': 4, 'Ubuntu Sans Mono': 4,
                'Kode Mono': 6,
                'SUSE': 8, 'SUSE Mono': 8,
                'Cutive': 10, 'Cutive Mono': 10,
                'Xanh Mono': 11,
            },
        },
        // Wallpapers get cooler the higher the level. "upload" = your own image.
        bgImage: {
            label: 'Background images', level: LATER, values: {
                'graphite-facets': 1,
                forest: 2, snowpeaks: 2, moss: 2, lunar: 2,
                'arctic-lights': 2, 'canyon-dusk': 2,
                dunes: 3, ocean: 4, topo: 5, geometry: 6, sakura: 7,
                dusk: 8, skyline: 9, aurora: 10, synthwave: 11,
                nebula: 12, ember: 13, circuit: 14,
                'tidal-break': 14, 'violet-folds': 14,
                upload: 10,
            },
        },
        customTheme: { label: 'Custom themes', level: 5 },
        glow: { label: 'Glow intensity', level: 11 },
        minAccuracy: { label: 'Min accuracy', level: 11 },
    };

    // What a locked setting falls back to (settings.js applies these).
    var LOCKED_DEFAULTS = {
        tapeMode: 'off',
        clickSounds: false,
        soundPack: 'Steelseries Apex Pro V2',
        font: 'JetBrains Mono',
        glow: 0,
        minAccuracy: '75%',
    };

    // Coins for reaching a level. Must match public.level_reward_coins().
    function coinsForLevel(level) {
        if (level < 2) return 0;
        return level <= 11 ? 500 : 1000;
    }

    // ── Level-up screen entries ─────────────────────────────────────────────
    // Each unlock: a short label for its pill, plus the details shown when it is clicked
    // (what it is, where to find it, how to use it) and where "Open in Settings" goes.

    var WALLPAPERS = {
        forest: { name: 'Misty Forest', file: 'forest.jpg', blurb: 'A shaded cedar forest with a mossy stream.' },
        snowpeaks: { name: 'Snow Peaks', file: 'snowpeaks.jpg', blurb: 'Snow-covered alpine ridges at first light.' },
        dunes: { name: 'Dunes', file: 'dunes.jpg', blurb: 'Layered sandstone mesas at dusk.' },
        ocean: { name: 'Ocean', file: 'ocean.png', blurb: 'Light rays falling through deep blue water.' },
        topo: { name: 'Topographic', file: 'topo.jpg', blurb: 'Engraved elevation contours over a dark map.' },
        geometry: { name: 'Geometry', file: 'geometry.png', blurb: 'Dark angular shapes with a neon edge.' },
        sakura: { name: 'Sakura', file: 'sakura.jpg', blurb: 'Pale cherry blossoms framing a plum evening sky.' },
        dusk: { name: 'Dusk', file: 'dusk.png', blurb: 'Mountains under a fading evening sky.' },
        skyline: { name: 'Night City', file: 'skyline.jpg', blurb: 'A rain-washed skyline with teal and amber lights.' },
        aurora: { name: 'Aurora', file: 'aurora.png', blurb: 'Northern lights rippling over the horizon.' },
        synthwave: { name: 'Synthwave', file: 'synthwave.jpg', blurb: 'A retro neon sun over an endless grid.' },
        nebula: { name: 'Nebula', file: 'nebula.jpg', blurb: 'Glowing clouds of gas drifting through deep space.' },
        ember: { name: 'Ember', file: 'ember.jpg', blurb: 'Hot sparks and embers rising out of the dark.' },
        circuit: { name: 'Circuit', file: 'circuit.jpg', blurb: 'Copper and teal traces on a matte black circuit board.' },
        'tidal-break': { name: 'Tidal Break', file: 'tidal-break.png', blurb: 'A breaking wave traced in white foam over dark blue water.' },
        'violet-folds': { name: 'Violet Folds', file: 'violet-folds.png', blurb: 'Layered violet and graphite planes in soft side light.' },
    };

    function wallpaper(id) {
        var w = WALLPAPERS[id];
        var url = '/assets/theme-bgs/' + w.file;
        if (window.usertypoThemeAssets) url = window.usertypoThemeAssets.normalizeDurableUrl(url);
        return {
            kind: 'bgImage',
            icon: 'wallpaper',
            label: 'Background',
            name: w.name,
            images: [{ id: id, name: w.name, url: url }],
            about: w.blurb + ' Backgrounds sit behind the whole site and follow your theme.',
            where: 'Settings → Look & Feel → Background Image.',
            how: 'Click Set to open the editor, then drag to position the image and adjust the opacity and zoom before saving.',
            open: { category: 'look-feel', subSetting: '' },
        };
    }

    function soundPack(name, about) {
        return {
            kind: 'soundPack',
            icon: 'graphic_eq',
            label: 'Sound pack',
            name: name,
            about: about + ' Click sounds play a keyboard sound for every letter you type.',
            where: 'Settings → Soundscape → Sound Pack.',
            how: 'Click Use to turn on click sounds with this pack. In Settings you can switch packs and set the volume.',
            open: { category: 'soundscape', subSetting: '' },
        };
    }

    function fonts(names, about) {
        return {
            kind: 'font',
            icon: 'text_fields',
            label: names.length > 1 ? 'New fonts' : 'New font',
            name: names.join(' & '),
            fonts: names,
            about: about,
            where: 'Settings → Look & Feel → Font.',
            how: 'Click Use to switch the typing test to this font. Unuse goes back to JetBrains Mono.',
            open: { category: 'look-feel', subSetting: 'Font' },
        };
    }

    var LEVEL_REWARDS = {
        2: { unlocks: [
            soundPack('Steelseries Apex Pro V2', 'Your first sound pack: crisp, light switches.'),
            fonts(['Roboto Mono', 'Roboto'], 'Roboto Mono is a clean monospace font; Roboto is a rounded sans-serif.'),
            wallpaper('forest'),
            wallpaper('snowpeaks'),
        ] },
        3: { unlocks: [
            soundPack('Lincoln Typewriter', 'An old mechanical typewriter, every key a solid clack.'),
            soundPack('Typewriter 1.0 Beta', 'A lighter, snappier typewriter sound.'),
            wallpaper('dunes'),
        ] },
        4: { unlocks: [
            fonts(['Ubuntu', 'Ubuntu Sans Mono'], 'Ubuntu is a friendly, modern sans-serif; Ubuntu Sans Mono is its monospace sibling.'),
            wallpaper('ocean'),
        ] },
        5: { unlocks: [
            soundPack('Razer Green Blackwidow Elite', 'Loud, clicky green switches.'),
            {
                kind: 'customTheme',
                icon: 'palette',
                label: 'Feature',
                name: 'Custom themes',
                about: 'Build your own colour theme: pick the background, text, caret and accent colours yourself.',
                where: 'Settings → Look & Feel → Theme → Custom Theme. Saved custom themes also show up in the theme picker in the footer.',
                how: 'Open the Custom Theme editor, change the colours and save. Your theme can be picked like any other.',
                open: { category: 'look-feel', subSetting: 'Theme', nestedSub: 'Custom Theme' },
            },
            wallpaper('topo'),
        ] },
        6: { unlocks: [
            {
                kind: 'tapeMode',
                icon: 'swap_vert',
                label: 'Feature',
                name: 'Tape mode',
                use: { kind: 'tapeMode', value: 'letter' },
                about: 'Tape mode changes how the text flows: instead of several lines, the test scrolls past while the current letter (or word) stays centred.',
                where: 'Settings → Cursor & Motion → Tape Mode.',
                how: 'Click Use to turn it on in Letter mode. In Settings you can pick Word mode to keep the current word centred instead.',
                open: { category: 'cursor-motion', subSetting: '' },
            },
            soundPack('Tealios V2 on PBT', 'Smooth linear switches with a deep, creamy thock.'),
            fonts(['Kode Mono'], 'Kode Mono is a techy monospace font with squared-off letters.'),
            wallpaper('geometry'),
        ] },
        7: { unlocks: [wallpaper('sakura')] },
        8: { unlocks: [
            fonts(['SUSE', 'SUSE Mono'], 'SUSE is a crisp geometric sans-serif; SUSE Mono is its monospace version.'),
            wallpaper('dusk'),
        ] },
        9: { unlocks: [
            soundPack('Cherry MX Speed Silver', 'Fast, light linear switches built for speed.'),
            wallpaper('skyline'),
        ] },
        10: { unlocks: [
            fonts(['Cutive', 'Cutive Mono'], 'Cutive and Cutive Mono have the look of classic typewriter type.'),
            soundPack('NK Cream', 'Self-lubricating switches with a smooth, poppy sound.'),
            wallpaper('aurora'),
            {
                kind: 'bgUpload',
                icon: 'add_photo_alternate',
                label: 'Feature',
                name: 'Your own background',
                about: 'Upload any image from your device and use it as the background behind the whole site.',
                where: 'Settings → Look & Feel → Background Image → Import.',
                how: 'Open the background picker, click Import and choose an image. Then set its position, opacity and zoom before saving.',
                open: { category: 'look-feel', subSetting: '' },
            },
        ] },
        11: { unlocks: [
            {
                kind: 'glow',
                icon: 'light_mode',
                label: 'Feature',
                name: 'Glow intensity',
                use: { kind: 'glow', value: 50 },
                about: 'Adds a soft glow in your theme colour around the text, caret and highlights.',
                where: 'Settings → Look & Feel → Glow Intensity.',
                how: 'Click Use to set the glow to 50%. Use the slider in Settings for any level from 0 to 100%.',
                open: { category: 'look-feel', subSetting: 'Glow Intensity' },
            },
            {
                kind: 'minAccuracy',
                icon: 'my_location',
                label: 'Feature',
                name: 'Min accuracy',
                about: 'Set a minimum accuracy. Tests that finish below it are flagged or discarded, so only clean runs count.',
                where: 'Settings → Results & Graphs → Min Accuracy.',
                how: 'Pick Off, 50%, 75%, 100% or enter a custom value.',
                open: { category: 'results-graphs', subSetting: '' },
            },
            fonts(['Xanh Mono'], 'Xanh Mono is an elegant monospace font with a hand-drawn feel.'),
            soundPack('Gateron Browns - Revolt', 'Tactile brown switches with a satisfying bump.'),
            wallpaper('synthwave'),
        ] },
        12: { unlocks: [wallpaper('nebula')] },
        13: { unlocks: [wallpaper('ember')] },
        14: { unlocks: [wallpaper('circuit'), wallpaper('tidal-break'), wallpaper('violet-folds')] },
    };

    // Details for the coin tile on the level-up screen.
    var COIN_INFO = {
        icon: 'toll',
        label: 'Coins',
        about: 'Coins are added to your balance, shown next to your avatar at the top of the page. You also earn 1 coin for every letter you type right the first time.',
        where: 'The coin counter next to your profile picture in the header.',
        how: 'Keep collecting: you will be able to spend coins in the upcoming marketplace.',
    };

    var state = readCache() || { known: false, signedIn: false, userId: null, level: 1, admin: false };
    state.known = false; // cached state is only a hint until the live state is loaded
    var lastSignature = '';

    function readCache() {
        try {
            var raw = localStorage.getItem(CACHE_KEY);
            if (!raw) return null;
            var o = JSON.parse(raw);
            if (!o || typeof o !== 'object') return null;
            return {
                known: false,
                signedIn: !!o.signedIn,
                userId: o.userId || null,
                level: Math.max(1, Math.floor(Number(o.level) || 1)),
                admin: !!o.admin,
            };
        } catch (e) {
            return null;
        }
    }

    function writeCache() {
        try {
            localStorage.setItem(CACHE_KEY, JSON.stringify({
                signedIn: state.signedIn, userId: state.userId, level: state.level, admin: state.admin,
            }));
        } catch (e) { /* ignore */ }
    }

    function signature() {
        return [state.known ? 1 : 0, state.signedIn ? 1 : 0, state.userId || '', state.level, state.admin ? 1 : 0].join('|');
    }

    function recompute() {
        var auth = window.usertypoAuth && typeof window.usertypoAuth.getState === 'function'
            ? window.usertypoAuth.getState()
            : null;
        if (!auth || !auth.isLoaded) {
            // Auth not ready: keep the cached hint, nothing is known yet.
            return emitIfChanged();
        }
        if (!auth.isSignedIn || !auth.user) {
            state = { known: true, signedIn: false, userId: null, level: 1, admin: false };
            writeCache();
            return emitIfChanged();
        }
        var userId = auth.user.id || null;
        if (state.userId !== userId) {
            state = { known: false, signedIn: true, userId: userId, level: 1, admin: false };
        }
        state.signedIn = true;
        var prog = window.usertypoProgression && typeof window.usertypoProgression.getCached === 'function'
            ? window.usertypoProgression.getCached()
            : null;
        var progLoaded = !!(prog && (!prog.userId || prog.userId === userId));
        if (progLoaded) state.level = Math.max(1, Math.floor(Number(prog.level) || 1));
        var profile = window.__USERTYPO_PROFILE__ || null;
        var profileLoaded = !!profile;
        if (profileLoaded) {
            state.admin = !!(window.usertypoAdmin && typeof window.usertypoAdmin.isAdmin === 'function'
                && window.usertypoAdmin.isAdmin());
        }
        state.known = progLoaded && profileLoaded;
        if (state.known) writeCache();
        if (!progLoaded && window.usertypoProgression && typeof window.usertypoProgression.getMine === 'function') {
            window.usertypoProgression.getMine().catch(function () { /* ignore */ });
        }
        return emitIfChanged();
    }

    function emitIfChanged() {
        var sig = signature();
        if (sig === lastSignature) return;
        lastSignature = sig;
        applyRootFlag();
        decorate(document);
        try {
            window.dispatchEvent(new CustomEvent('usertypo:unlocks-changed', { detail: getState() }));
        } catch (e) { /* ignore */ }
    }

    function applyRootFlag() {
        try {
            document.documentElement.setAttribute('data-user-level', String(state.level));
        } catch (e) { /* ignore */ }
    }

    function getState() {
        return { known: state.known, signedIn: state.signedIn, level: state.level, admin: state.admin };
    }

    function requiredLevel(feature, value) {
        var rule = RULES[feature];
        if (!rule) return 1;
        if (rule.values && value != null && Object.prototype.hasOwnProperty.call(rule.values, String(value))) {
            return rule.values[String(value)];
        }
        return rule.level;
    }

    function isUnlocked(feature, value) {
        if (state.admin) return true;
        var req = requiredLevel(feature, value);
        if (req == null) return false;
        return state.level >= req;
    }

    /** True when at least one value of a feature is usable (e.g. any background image). */
    function anyUnlocked(feature) {
        if (state.admin) return true;
        var rule = RULES[feature];
        if (!rule) return true;
        if (rule.level != null && state.level >= rule.level) return true;
        var values = rule.values || {};
        return Object.keys(values).some(function (k) {
            return values[k] != null && state.level >= values[k];
        });
    }

    function lowestLevel(feature) {
        var rule = RULES[feature];
        if (!rule) return 1;
        var levels = [];
        if (rule.level != null) levels.push(rule.level);
        Object.keys(rule.values || {}).forEach(function (k) {
            if (rule.values[k] != null && rule.values[k] > 1) levels.push(rule.values[k]);
        });
        return levels.length ? Math.min.apply(Math, levels) : null;
    }

    function lockMessage(feature, value, req) {
        if (req === undefined) req = requiredLevel(feature, value);
        if (req == null) return 'Unlocks at a later level';
        if (!state.signedIn) return 'Sign in and reach level ' + req + ' to unlock';
        return 'Reach level ' + req + ' to unlock';
    }

    // ── DOM locking ──────────────────────────────────────────────────────────

    function optValue(btn) {
        return String(btn.getAttribute('data-original-text') || btn.textContent || '')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function setLocked(el, locked, message) {
        if (!el) return;
        if (locked) {
            el.classList.add('ut-locked');
            el.setAttribute('aria-disabled', 'true');
            el.setAttribute('data-lock-msg', message);
            el.setAttribute('title', message);
            // The lock icon is a CSS ::after (global.css) so button text, which
            // settings.js reads as the value, stays untouched.
        } else if (el.classList.contains('ut-locked')) {
            el.classList.remove('ut-locked');
            el.removeAttribute('aria-disabled');
            el.removeAttribute('data-lock-msg');
            el.removeAttribute('title');
        }
    }

    function lockOpt(btn, feature, value) {
        var ok = isUnlocked(feature, value);
        setLocked(btn, !ok, ok ? '' : lockMessage(feature, value));
    }

    function eachIn(root, selector, fn) {
        if (!root || !root.querySelectorAll) return;
        root.querySelectorAll(selector).forEach(fn);
    }

    function decorate(root) {
        root = root || document;
        if (!root.querySelectorAll) return;

        eachIn(root, '[data-setting="cursor.tapeMode"] .opt-btn', function (btn) {
            var v = optValue(btn).toLowerCase();
            if (v === 'off') setLocked(btn, false);
            else lockOpt(btn, 'tapeMode', v);
        });

        eachIn(root, '.toggle-track[data-setting="soundscape.clickSounds"]', function (track) {
            lockOpt(track, 'clickSounds', null);
        });

        eachIn(root, '[data-setting="soundscape.soundPack"] .opt-btn', function (btn) {
            lockOpt(btn, 'soundPack', optValue(btn));
        });

        eachIn(root, '[data-setting="lookFeel.fontFamily"] .opt-btn', function (btn) {
            lockOpt(btn, 'font', optValue(btn));
        });

        eachIn(root, '[data-setting="resultsAndGraphs.minAccuracy"] .opt-btn', function (btn) {
            if (btn.closest('.custom-popover')) return;
            var v = optValue(btn);
            if (v === LOCKED_DEFAULTS.minAccuracy) setLocked(btn, false);
            else lockOpt(btn, 'minAccuracy', v);
        });

        eachIn(root, '[data-setting="lookFeel.glowIntensity"]', function (row) {
            var ok = isUnlocked('glow');
            var input = row.querySelector('input[type="range"]');
            if (input) input.disabled = !ok;
            setLocked(row, !ok, ok ? '' : lockMessage('glow'));
        });

        // Custom theme: the "Custom Theme" entry on the settings page and custom themes in the footer picker.
        var customOk = isUnlocked('customTheme');
        var customMsg = customOk ? '' : lockMessage('customTheme');
        eachIn(root, '[data-sub-title="Custom Theme"] .sub-card-header, [data-open-custom-theme], .footer-picker-list-item[data-theme^="custom"]', function (el) {
            setLocked(el, !customOk, customMsg);
        });
        eachIn(root, '#custom-theme-editor', function (editor) {
            var sub = editor.closest('.sub-setting-content');
            var trigger = sub && sub.previousElementSibling;
            if (trigger && trigger.matches && trigger.matches('button')) setLocked(trigger, !customOk, customMsg);
        });

        // Background images: the trigger needs at least one unlocked image; tiles are per image.
        var bgAny = anyUnlocked('bgImage');
        eachIn(root, '[data-theme-bg-trigger]', function (el) {
            setLocked(el, !bgAny, bgAny ? '' : lockMessage('bgImage', null, lowestLevel('bgImage')));
        });
        eachIn(root, '[data-theme-bg-default]', function (tile) {
            lockOpt(tile, 'bgImage', tile.getAttribute('data-theme-bg-default'));
        });
        eachIn(root, '#theme-bg-import', function (btn) {
            lockOpt(btn, 'bgImage', 'upload');
        });
    }

    function toast(message) {
        if (window.usertypoNotifications && typeof window.usertypoNotifications.showToast === 'function') {
            window.usertypoNotifications.showToast(message, 'lock');
        }
    }

    // Block every interaction with a locked control before its own handlers run.
    function guard(e) {
        var t = e.target;
        var el = t && t.closest ? t.closest('.ut-locked') : null;
        if (!el) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.type === 'click') {
            el.classList.remove('ut-lock-shake');
            void el.offsetWidth;
            el.classList.add('ut-lock-shake');
            toast(el.getAttribute('data-lock-msg') || 'Locked');
        }
    }
    document.addEventListener('click', guard, true);
    document.addEventListener('pointerdown', function (e) {
        var el = e.target && e.target.closest ? e.target.closest('.ut-locked') : null;
        if (el && el.querySelector('input[type="range"]')) e.preventDefault();
    }, true);

    function init() {
        applyRootFlag();
        if (window.usertypoAuth && typeof window.usertypoAuth.onChange === 'function') {
            window.usertypoAuth.onChange(function () { recompute(); });
        }
        window.addEventListener('usertypo:progression-updated', recompute);
        window.addEventListener('usertypo:profile-synced', recompute);
        recompute();
    }

    window.usertypoUnlocks = {
        RULES: RULES,
        LEVEL_REWARDS: LEVEL_REWARDS,
        COIN_INFO: COIN_INFO,
        LOCKED_DEFAULTS: LOCKED_DEFAULTS,
        getState: getState,
        isKnown: function () { return state.known; },
        isUnlocked: isUnlocked,
        anyUnlocked: anyUnlocked,
        requiredLevel: requiredLevel,
        lockMessage: lockMessage,
        decorate: decorate,
        recompute: recompute,
        coinsForLevel: coinsForLevel,
        rewardsForLevels: function (from, to) {
            var out = [];
            for (var L = Math.max(2, (from || 1) + 1); L <= (to || 1); L++) {
                var r = LEVEL_REWARDS[L] || {};
                out.push({ level: L, rewards: { coins: coinsForLevel(L), unlocks: r.unlocks || [] } });
            }
            return out;
        },
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
