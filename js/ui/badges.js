/**
 * Profile badges — art, rows, show-all box, and badge lookups.
 * Public API: window.usertypoBadges
 */
(function () {
    var CACHE_TTL_MS = 120000;
    var cache = Object.create(null);
    var uidCounter = 0;

    var ORDER = ['owner', 'builder', 'discord_mod', 'contributor', 'tester', 'discord_first_100', 'first_100', 'first_1k'];

    var DEFS = {
        owner: {
            name: 'Owner',
            description: 'One of the owners of usertypo_.',
        },
        builder: {
            name: 'Builder',
            description: 'Built usertypo_ from the ground up.',
        },
        discord_mod: {
            name: 'Discord Mod',
            description: 'Keeps the usertypo_ Discord community running smoothly.',
        },
        contributor: {
            name: 'Contributor',
            description: 'Helped build usertypo_.',
        },
        tester: {
            name: 'Tester',
            description: 'Helped test usertypo_ features before they shipped.',
        },
        discord_first_100: {
            name: 'First 100 Discord',
            description: 'One of the first 100 members of the usertypo_ Discord server.',
        },
        first_100: {
            name: 'First 100',
            description: 'One of the first 100 players to finish level 1 on usertypo_.',
        },
        first_1k: {
            name: 'First 1K',
            description: 'One of the first 1,000 players to finish level 1 on usertypo_.',
        },
    };

    var DISCORD_PATH =
        'M107.7,8.07A105.15,105.15,0,0,0,81.47,0a72.06,72.06,0,0,0-3.36,6.83A97.68,97.68,0,0,0,49,6.83,' +
        '72.37,72.37,0,0,0,45.64,0,105.89,105.89,0,0,0,19.39,8.09C2.79,32.65-1.71,56.6.54,80.21h0A105.73,' +
        '105.73,0,0,0,32.71,96.36,77.7,77.7,0,0,0,39.6,85.25a68.42,68.42,0,0,1-10.85-5.18c.91-.66,1.8-1.34,' +
        '2.66-2a75.57,75.57,0,0,0,64.32,0c.87.71,1.76,1.39,2.66,2a68.68,68.68,0,0,1-10.87,5.19,77,77,0,0,0,' +
        '6.89,11.1A105.25,105.25,0,0,0,126.6,80.22h0C129.24,52.84,122.09,29.11,107.7,8.07ZM42.45,65.69C36.18,' +
        '65.69,31,60,31,53s5-12.74,11.43-12.74S54,46,53.89,53,48.84,65.69,42.45,65.69Zm42.24,0C78.41,65.69,' +
        '73.25,60,73.25,53s5-12.74,11.44-12.74S96.23,46,96.12,53,91.08,65.69,84.69,65.69Z';

    var STAR_PATH = 'M0,-3.2 C0.35,-0.9 0.9,-0.35 3.2,0 C0.9,0.35 0.35,0.9 0,3.2 C-0.35,0.9 -0.9,0.35 -3.2,0 C-0.9,-0.35 -0.35,-0.9 0,-3.2Z';

    // Pixel-grid redraw of the usertypo_ favicon mark (USER / o / caret), 32×32 space.
    var GLYPHS = {
        U: ['#..#', '#..#', '#..#', '#..#', '.##.'],
        S: ['.###', '#...', '.##.', '...#', '###.'],
        E: ['####', '#...', '###.', '#...', '####'],
        R: ['###.', '#..#', '###.', '#.#.', '#..#'],
    };
    var O_GLYPH = [
        '..####..',
        '.######.',
        '##....##',
        '##....##',
        '##....##',
        '##....##',
        '##....##',
        '.######.',
        '..####..',
    ];

    function pixelPath(rows, originX, originY, pixel) {
        var d = '';
        for (var r = 0; r < rows.length; r++) {
            var row = rows[r];
            var c = 0;
            while (c < row.length) {
                if (row.charAt(c) !== '#') { c++; continue; }
                var start = c;
                while (c < row.length && row.charAt(c) === '#') c++;
                var x = +(originX + start * pixel).toFixed(2);
                var y = +(originY + r * pixel).toFixed(2);
                var w = +((c - start) * pixel).toFixed(2);
                d += 'M' + x + ' ' + y + 'h' + w + 'v' + pixel + 'h' + (-w) + 'z';
            }
        }
        return d;
    }

    var MARK_USER_PATH = (function () {
        var pixel = 0.8;
        var x = 8.4;
        var d = '';
        ['U', 'S', 'E', 'R'].forEach(function (ch) {
            d += pixelPath(GLYPHS[ch], x, 8.2, pixel);
            x += 5 * pixel;
        });
        return d;
    })();
    var MARK_O_PATH = pixelPath(O_GLYPH, 8.2, 13, 0.9);

    function starburstPath(points, outer, inner) {
        var d = '';
        for (var i = 0; i < points * 2; i++) {
            var r = i % 2 === 0 ? outer : inner;
            var a = (Math.PI * i) / points - Math.PI / 2;
            d += (i ? 'L' : 'M') + (16 + r * Math.cos(a)).toFixed(2) + ' ' + (16 + r * Math.sin(a)).toFixed(2);
        }
        return d + 'Z';
    }
    var SEAL_PATH = starburstPath(14, 15.2, 13.2);

    function gearPath(teeth, outer, root, tipHalf, rootHalf) {
        var step = (Math.PI * 2) / teeth;
        var pt = function (r, a) {
            return (16 + r * Math.cos(a)).toFixed(2) + ' ' + (16 + r * Math.sin(a)).toFixed(2);
        };
        var d = '';
        for (var i = 0; i < teeth; i++) {
            var a = i * step - Math.PI / 2;
            d += (i ? 'L' : 'M') + pt(root, a - rootHalf) +
                'L' + pt(outer, a - tipHalf) +
                'L' + pt(outer, a + tipHalf) +
                'L' + pt(root, a + rootHalf) +
                'A' + root + ' ' + root + ' 0 0 1 ' + pt(root, a + step - rootHalf);
        }
        return d + 'Z';
    }
    var GEAR_PATH = gearPath(10, 15.3, 12.6, 0.13, 0.2);

    function escapeHtml(value) {
        if (window.usertypoEscape && typeof window.usertypoEscape.html === 'function') {
            return window.usertypoEscape.html(value);
        }
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function nextUid() {
        uidCounter += 1;
        return 'utb' + uidCounter;
    }

    function normalize(list) {
        var seen = Object.create(null);
        var out = [];
        (Array.isArray(list) ? list : []).forEach(function (id) {
            var key = String(id || '').trim();
            if (!DEFS[key] || seen[key]) return;
            seen[key] = true;
            out.push(key);
        });
        out.sort(function (a, b) { return ORDER.indexOf(a) - ORDER.indexOf(b); });
        return out;
    }

    function sheen(uid, clipShape) {
        return '<clipPath id="' + uid + '-clip">' + clipShape + '</clipPath>' +
            '<g clip-path="url(#' + uid + '-clip)"><g transform="rotate(22 16 16)">' +
                '<rect class="ut-badge__sheen" x="-14" y="-10" width="9" height="52" fill="url(#' + uid + '-sheen)"></rect>' +
            '</g></g>';
    }

    function sheenGradient(uid) {
        return '<linearGradient id="' + uid + '-sheen" x1="0" y1="0" x2="1" y2="0">' +
            '<stop offset="0" stop-color="#fff" stop-opacity="0"></stop>' +
            '<stop offset="0.5" stop-color="#fff" stop-opacity="0.75"></stop>' +
            '<stop offset="1" stop-color="#fff" stop-opacity="0"></stop>' +
        '</linearGradient>';
    }

    function star(x, y, scale, extraClass) {
        return '<g transform="translate(' + x + ' ' + y + ') scale(' + scale + ')">' +
            '<path class="ut-badge__spark' + (extraClass ? ' ' + extraClass : '') + '" d="' + STAR_PATH + '" fill="#fff"></path>' +
        '</g>';
    }

    function artGoldHex(uid, label) {
        var outer = 'M16 1.5L28.6 8.75V23.25L16 30.5L3.4 23.25V8.75Z';
        var inner = 'M16 4.3L26.2 10.15V21.85L16 27.7L5.8 21.85V10.15Z';
        return '<defs>' +
                '<linearGradient id="' + uid + '-rim" x1="0" y1="0" x2="0" y2="1">' +
                    '<stop offset="0" stop-color="#FFF6C9"></stop>' +
                    '<stop offset="0.5" stop-color="#F2A516"></stop>' +
                    '<stop offset="1" stop-color="#9A5200"></stop>' +
                '</linearGradient>' +
                '<linearGradient id="' + uid + '-fill" x1="0" y1="0" x2="0.4" y2="1">' +
                    '<stop offset="0" stop-color="#FFF1A8"></stop>' +
                    '<stop offset="0.45" stop-color="#FFD24A"></stop>' +
                    '<stop offset="1" stop-color="#FF9F1C"></stop>' +
                '</linearGradient>' +
                sheenGradient(uid) +
            '</defs>' +
            '<path d="' + outer + '" fill="url(#' + uid + '-rim)"></path>' +
            '<path d="' + inner + '" fill="url(#' + uid + '-fill)"></path>' +
            '<path d="M16 4.3L26.2 10.15V15.2H5.8V10.15Z" fill="#fff" opacity="0.22"></path>' +
            '<text x="16" y="19.3" text-anchor="middle" class="ut-badge__num" font-size="9.2" fill="#7A3A00">' + label + '</text>' +
            sheen(uid, '<path d="' + inner + '"></path>') +
            star(26.6, 5.4, 1, 'ut-badge__spark--a') +
            star(5.2, 25.6, 0.6, 'ut-badge__spark--b');
    }

    function artAmethystDiamond(uid, label, fontSize) {
        var outer = 'M16 1.2L30.8 16L16 30.8L1.2 16Z';
        var inner = 'M16 4.4L27.6 16L16 27.6L4.4 16Z';
        return '<defs>' +
                '<linearGradient id="' + uid + '-rim" x1="0" y1="0" x2="1" y2="1">' +
                    '<stop offset="0" stop-color="#F5D0FE"></stop>' +
                    '<stop offset="0.55" stop-color="#9333EA"></stop>' +
                    '<stop offset="1" stop-color="#581C87"></stop>' +
                '</linearGradient>' +
                '<linearGradient id="' + uid + '-fill" x1="0" y1="0" x2="1" y2="1">' +
                    '<stop offset="0" stop-color="#D8B4FE"></stop>' +
                    '<stop offset="0.5" stop-color="#A855F7"></stop>' +
                    '<stop offset="1" stop-color="#EC4899"></stop>' +
                '</linearGradient>' +
                sheenGradient(uid) +
            '</defs>' +
            '<path d="' + outer + '" fill="url(#' + uid + '-rim)"></path>' +
            '<path d="' + inner + '" fill="url(#' + uid + '-fill)"></path>' +
            '<path d="M16 4.4L27.6 16H16Z" fill="#fff" opacity="0.2"></path>' +
            '<path d="M16 27.6L4.4 16H16Z" fill="#3B0764" opacity="0.18"></path>' +
            '<text x="16" y="19.1" text-anchor="middle" class="ut-badge__num" font-size="' + fontSize + '" fill="#fff" stroke="#4C1D95" stroke-width="1.1" paint-order="stroke">' + label + '</text>' +
            sheen(uid, '<path d="' + inner + '"></path>') +
            star(24.6, 6.6, 0.75, 'ut-badge__spark--a');
    }

    function artDiscord(uid) {
        var shield = 'M16 1.6L28.2 5.9V15.3C28.2 22.7 23 28.1 16 30.5C9 28.1 3.8 22.7 3.8 15.3V5.9Z';
        var inner = 'M16 4.2L25.8 7.7V15.3C25.8 21.3 21.7 25.8 16 27.9C10.3 25.8 6.2 21.3 6.2 15.3V7.7Z';
        return '<defs>' +
                '<linearGradient id="' + uid + '-rim" x1="0" y1="0" x2="0" y2="1">' +
                    '<stop offset="0" stop-color="#E0E3FF"></stop>' +
                    '<stop offset="0.45" stop-color="#8C95FF"></stop>' +
                    '<stop offset="1" stop-color="#2F37A0"></stop>' +
                '</linearGradient>' +
                '<radialGradient id="' + uid + '-fill" cx="0.5" cy="0.3" r="0.8">' +
                    '<stop offset="0" stop-color="#8F98FF"></stop>' +
                    '<stop offset="0.55" stop-color="#5865F2"></stop>' +
                    '<stop offset="1" stop-color="#343DAE"></stop>' +
                '</radialGradient>' +
                sheenGradient(uid) +
            '</defs>' +
            '<path d="' + shield + '" fill="url(#' + uid + '-rim)"></path>' +
            '<path d="' + inner + '" fill="url(#' + uid + '-fill)"></path>' +
            '<path d="M16 4.2V27.9C21.7 25.8 25.8 21.3 25.8 15.3V7.7Z" fill="#1E2275" opacity="0.2"></path>' +
            '<path d="M16 4.2L25.8 7.7V12.6H6.2V7.7Z" fill="#fff" opacity="0.13"></path>' +
            '<g transform="translate(9.2 10.8) scale(0.107)"><path d="' + DISCORD_PATH + '" fill="#1E2275" opacity="0.35" transform="translate(0 9)"></path>' +
                '<path d="' + DISCORD_PATH + '" fill="#fff"></path></g>' +
            '<path class="ut-badge__trace" d="' + shield + '" pathLength="100" fill="none" stroke="#fff" stroke-width="1.1" stroke-linecap="round" stroke-dasharray="14 86"></path>' +
            sheen(uid, '<path d="' + inner + '"></path>') +
            star(27.4, 4.4, 0.7, 'ut-badge__spark--a') +
            star(4.4, 26.8, 0.5, 'ut-badge__spark--b');
    }

    function artContributor(uid) {
        return '<defs>' + sheenGradient(uid) + '</defs>' +
            '<rect class="ut-badge__tile" x="2" y="2" width="28" height="28" rx="8"></rect>' +
            '<rect class="ut-badge__tile-shine" x="3.2" y="3.2" width="25.6" height="11" rx="7"></rect>' +
            '<path class="ut-badge__mark-fg" d="' + MARK_USER_PATH + '"></path>' +
            '<path class="ut-badge__mark-o" d="' + MARK_O_PATH + '"></path>' +
            '<rect class="ut-badge__mark-fg ut-badge__caret" x="16.3" y="22.1" width="7.6" height="1.6" rx="0.3"></rect>' +
            sheen(uid, '<rect x="2" y="2" width="28" height="28" rx="8"></rect>');
    }

    function artTester(uid) {
        return '<defs>' +
                '<linearGradient id="' + uid + '-rim" x1="0" y1="0" x2="0" y2="1">' +
                    '<stop offset="0" stop-color="#D1FAE5"></stop>' +
                    '<stop offset="0.5" stop-color="#10B981"></stop>' +
                    '<stop offset="1" stop-color="#065F46"></stop>' +
                '</linearGradient>' +
                '<radialGradient id="' + uid + '-core" cx="0.5" cy="0.4" r="0.65">' +
                    '<stop offset="0" stop-color="#0B6B50"></stop>' +
                    '<stop offset="1" stop-color="#022C22"></stop>' +
                '</radialGradient>' +
                '<linearGradient id="' + uid + '-lid" x1="0" y1="0" x2="0" y2="1">' +
                    '<stop offset="0" stop-color="#F8FAFC"></stop>' +
                    '<stop offset="1" stop-color="#A7B0BE"></stop>' +
                '</linearGradient>' +
                '<clipPath id="' + uid + '-coreclip"><circle cx="16" cy="16" r="12.4"></circle></clipPath>' +
                sheenGradient(uid) +
            '</defs>' +
            '<circle cx="16" cy="16" r="14.8" fill="url(#' + uid + '-rim)"></circle>' +
            '<circle cx="16" cy="16" r="12.4" fill="url(#' + uid + '-core)"></circle>' +
            '<g clip-path="url(#' + uid + '-coreclip)">' +
                '<path d="M8.4 26C8.4 20.2 11.6 17.2 16 17.2C20.4 17.2 23.6 20.2 23.6 26Z" fill="#2DD4BF"></path>' +
                '<path d="M14.3 17.4L16 19.4L17.7 17.4Z" fill="#ECFDF5"></path>' +
            '</g>' +
            '<circle cx="16" cy="11.6" r="3.5" fill="#FCD5B5"></circle>' +
            '<path d="M12.5 11.5C12.2 8.6 13.9 7.3 16 7.3C18.3 7.3 19.9 8.7 19.5 11.5C18.7 10.2 17.3 9.8 16 9.9C14.5 9.9 13.2 10.4 12.5 11.5Z" fill="#1F2937"></path>' +
            '<rect x="9.4" y="16.6" width="13.2" height="7.6" rx="1.1" fill="url(#' + uid + '-lid)"></rect>' +
            '<g class="ut-badge__code" fill="none" stroke="#059669" stroke-width="0.95" stroke-linecap="round" stroke-linejoin="round">' +
                '<path d="M14.1 18.9L12.7 20.4L14.1 21.9"></path>' +
                '<path d="M16.6 18.6L15.4 22.2"></path>' +
                '<path d="M17.9 18.9L19.3 20.4L17.9 21.9"></path>' +
            '</g>' +
            '<rect x="7" y="24" width="18" height="1.7" rx="0.85" fill="#CBD5E1"></rect>' +
            '<rect x="7.6" y="24" width="16.8" height="0.55" rx="0.27" fill="#fff" opacity="0.7"></rect>' +
            sheen(uid, '<circle cx="16" cy="16" r="12.4"></circle>') +
            star(26.4, 6.2, 0.8, 'ut-badge__spark--a') +
            star(5.8, 25.2, 0.55, 'ut-badge__spark--b');
    }

    function artDiscordFirst100(uid) {
        return '<defs>' +
                '<linearGradient id="' + uid + '-rim" x1="0" y1="0" x2="1" y2="1">' +
                    '<stop offset="0" stop-color="#D5D9FF"></stop>' +
                    '<stop offset="0.5" stop-color="#5865F2"></stop>' +
                    '<stop offset="1" stop-color="#2F37A0"></stop>' +
                '</linearGradient>' +
                '<radialGradient id="' + uid + '-core" cx="0.5" cy="0.3" r="0.75">' +
                    '<stop offset="0" stop-color="#8891FF"></stop>' +
                    '<stop offset="0.6" stop-color="#5865F2"></stop>' +
                    '<stop offset="1" stop-color="#3B44B8"></stop>' +
                '</radialGradient>' +
                sheenGradient(uid) +
            '</defs>' +
            '<path class="ut-badge__seal" d="' + SEAL_PATH + '" fill="url(#' + uid + '-rim)"></path>' +
            '<circle cx="16" cy="16" r="11.6" fill="url(#' + uid + '-core)"></circle>' +
            '<path d="M4.4 16A11.6 11.6 0 0 1 27.6 16Z" fill="#fff" opacity="0.12"></path>' +
            '<g transform="translate(10.28 7.2) scale(0.09)"><path d="' + DISCORD_PATH + '" fill="#fff"></path></g>' +
            '<text x="16" y="24.2" text-anchor="middle" class="ut-badge__num" font-size="7.6" fill="#fff" stroke="#262D8C" stroke-width="1.2" paint-order="stroke">100</text>' +
            sheen(uid, '<circle cx="16" cy="16" r="11.6"></circle>') +
            star(26.2, 5.4, 0.8, 'ut-badge__spark--a');
    }

    function artOwner(uid) {
        var crown = 'M5.4 22.2L3.2 9.6L10.4 15.2L16 5.4L21.6 15.2L28.8 9.6L26.6 22.2Z';
        var band = 'M5 21.6H27A1.4 1.4 0 0 1 28.4 23V26.4A1.4 1.4 0 0 1 27 27.8H5A1.4 1.4 0 0 1 3.6 26.4V23A1.4 1.4 0 0 1 5 21.6Z';
        return '<defs>' +
                '<linearGradient id="' + uid + '-gold" x1="0" y1="0" x2="0" y2="1">' +
                    '<stop offset="0" stop-color="#FFF6C2"></stop>' +
                    '<stop offset="0.45" stop-color="#FFCB3D"></stop>' +
                    '<stop offset="1" stop-color="#D98300"></stop>' +
                '</linearGradient>' +
                '<linearGradient id="' + uid + '-band" x1="0" y1="0" x2="0" y2="1">' +
                    '<stop offset="0" stop-color="#FFD966"></stop>' +
                    '<stop offset="1" stop-color="#B86A00"></stop>' +
                '</linearGradient>' +
                '<radialGradient id="' + uid + '-ruby" cx="0.38" cy="0.3" r="0.8">' +
                    '<stop offset="0" stop-color="#FFC2C8"></stop>' +
                    '<stop offset="0.45" stop-color="#FF4D5E"></stop>' +
                    '<stop offset="1" stop-color="#A30F25"></stop>' +
                '</radialGradient>' +
                sheenGradient(uid) +
            '</defs>' +
            '<path d="' + crown + '" fill="url(#' + uid + '-gold)" stroke="#7A4300" stroke-width="0.8" stroke-linejoin="round"></path>' +
            '<path d="M16 5.4L21.6 15.2L16 13.2L10.4 15.2Z" fill="#fff" opacity="0.28"></path>' +
            '<circle cx="3.2" cy="9.6" r="1.9" fill="url(#' + uid + '-gold)" stroke="#7A4300" stroke-width="0.7"></circle>' +
            '<circle cx="16" cy="5.2" r="2.1" fill="url(#' + uid + '-gold)" stroke="#7A4300" stroke-width="0.7"></circle>' +
            '<circle cx="28.8" cy="9.6" r="1.9" fill="url(#' + uid + '-gold)" stroke="#7A4300" stroke-width="0.7"></circle>' +
            '<path class="ut-badge__gem" d="M16 12.6L19.1 16.9L16 21.2L12.9 16.9Z" fill="url(#' + uid + '-ruby)" stroke="#7A0A1B" stroke-width="0.6" stroke-linejoin="round"></path>' +
            '<path d="M16 12.6L17.5 14.7H14.5Z" fill="#fff" opacity="0.6"></path>' +
            '<path d="' + band + '" fill="url(#' + uid + '-band)" stroke="#7A4300" stroke-width="0.8"></path>' +
            '<rect x="4.8" y="22.4" width="22.4" height="1" rx="0.5" fill="#fff" opacity="0.4"></rect>' +
            '<circle cx="9.4" cy="24.7" r="1.25" fill="url(#' + uid + '-ruby)"></circle>' +
            '<circle cx="16" cy="24.7" r="1.25" fill="#5EEAD4"></circle>' +
            '<circle cx="22.6" cy="24.7" r="1.25" fill="url(#' + uid + '-ruby)"></circle>' +
            sheen(uid, '<path d="' + crown + '"></path><path d="' + band + '"></path>') +
            star(27.6, 3.6, 0.85, 'ut-badge__spark--a') +
            star(4.2, 3.8, 0.55, 'ut-badge__spark--b');
    }

    function artBuilder(uid) {
        var grid = '';
        for (var g = 6; g <= 26; g += 4) {
            grid += 'M' + g + ' 4V28M4 ' + g + 'H28';
        }
        var tool = 'fill="#F0F9FF" stroke="#0C4A6E" stroke-width="0.55" stroke-linejoin="round"';
        return '<defs>' +
                '<linearGradient id="' + uid + '-rim" x1="0" y1="0" x2="1" y2="1">' +
                    '<stop offset="0" stop-color="#E0F2FE"></stop>' +
                    '<stop offset="0.5" stop-color="#38BDF8"></stop>' +
                    '<stop offset="1" stop-color="#075985"></stop>' +
                '</linearGradient>' +
                '<radialGradient id="' + uid + '-core" cx="0.5" cy="0.35" r="0.75">' +
                    '<stop offset="0" stop-color="#1E88D0"></stop>' +
                    '<stop offset="1" stop-color="#0B3B66"></stop>' +
                '</radialGradient>' +
                '<clipPath id="' + uid + '-coreclip"><circle cx="16" cy="16" r="10.8"></circle></clipPath>' +
                '<mask id="' + uid + '-jaw" maskUnits="userSpaceOnUse" x="0" y="0" width="32" height="32">' +
                    '<rect x="0" y="0" width="32" height="32" fill="#fff"></rect>' +
                    '<rect x="15" y="6" width="2" height="4.4" rx="0.4" fill="#000"></rect>' +
                '</mask>' +
                sheenGradient(uid) +
            '</defs>' +
            '<path class="ut-badge__gear" d="' + GEAR_PATH + '" fill="url(#' + uid + '-rim)"></path>' +
            '<circle cx="16" cy="16" r="10.8" fill="url(#' + uid + '-core)"></circle>' +
            '<path d="' + grid + '" clip-path="url(#' + uid + '-coreclip)" stroke="#7DD3FC" stroke-width="0.3" opacity="0.35"></path>' +
            '<circle cx="16" cy="16" r="10.8" fill="none" stroke="#BAE6FD" stroke-width="0.6" opacity="0.6"></circle>' +
            '<g transform="rotate(-45 16 16)">' +
                '<g mask="url(#' + uid + '-jaw)"><circle cx="16" cy="9.6" r="3" ' + tool + '></circle></g>' +
                '<rect x="15" y="11.6" width="2" height="13.8" rx="1" ' + tool + '></rect>' +
            '</g>' +
            '<g transform="rotate(45 16 16)">' +
                '<rect x="15.05" y="11" width="1.9" height="13.4" rx="0.95" fill="#FDE68A" stroke="#78350F" stroke-width="0.55"></rect>' +
                '<path d="M12.6 7.6H19.4C20 7.6 20.4 8 20.4 8.6V10.6C20.4 11.2 20 11.6 19.4 11.6H12.6L11.6 9.6Z" ' + tool + '></path>' +
            '</g>' +
            sheen(uid, '<circle cx="16" cy="16" r="10.8"></circle>') +
            star(26.8, 5, 0.8, 'ut-badge__spark--a') +
            star(5.2, 26.6, 0.55, 'ut-badge__spark--b');
    }

    function art(id) {
        var uid = nextUid();
        if (id === 'owner') return artOwner(uid);
        if (id === 'builder') return artBuilder(uid);
        if (id === 'first_100') return artAmethystDiamond(uid, '100', 8.2);
        if (id === 'first_1k') return artGoldHex(uid, '1K');
        if (id === 'discord_mod') return artDiscord(uid);
        if (id === 'contributor') return artContributor(uid);
        if (id === 'tester') return artTester(uid);
        if (id === 'discord_first_100') return artDiscordFirst100(uid);
        return '';
    }

    /**
     * One badge.
     * @param {string} id
     * @param {object} [options]
     * @param {string} [options.size] xs|sm|md|lg
     * @param {boolean} [options.tip] delayed hover tip (default true)
     */
    function renderOne(id, options) {
        var def = DEFS[id];
        if (!def) return '';
        var opts = options || {};
        var size = opts.size || 'md';
        var tip = opts.tip !== false;
        var label = def.name + ' — ' + def.description;
        return '<span class="ut-badge ut-badge--' + id + ' ut-badge--' + size + '"' +
            ' role="img" aria-label="' + escapeHtml(label) + '"' +
            (tip ? ' data-tip="' + escapeHtml(def.name) + '"' : '') + '>' +
            '<svg class="ut-badge__svg" viewBox="0 0 32 32" aria-hidden="true" focusable="false">' +
                art(id) +
            '</svg>' +
        '</span>';
    }

    /** Inline list of badges; `options.max` caps how many are shown. */
    function render(badges, options) {
        var list = normalize(badges);
        var max = options && Number(options.max);
        if (max > 0) list = list.slice(0, max);
        return list.map(function (id) {
            return renderOne(id, options);
        }).join('');
    }

    /**
     * Row above an avatar: first `max` badges plus a Show all button when there are more.
     * @param {string[]} badges
     * @param {object} [options]
     * @param {number} [options.max] default 5
     * @param {string} [options.size] default md
     * @param {string} [options.username]
     */
    function renderRow(badges, options) {
        var list = normalize(badges);
        if (!list.length) return '';
        var opts = options || {};
        var max = Math.max(1, Number(opts.max) || 5);
        var size = opts.size || 'md';
        var shown = list.slice(0, max);
        var hidden = list.length - shown.length;
        var html = shown.map(function (id) { return renderOne(id, { size: size }); }).join('');
        if (hidden > 0) {
            html += '<button type="button" class="ut-badge-more"' +
                ' data-badges="' + escapeHtml(list.join(',')) + '"' +
                ' data-username="' + escapeHtml(opts.username || '') + '"' +
                ' aria-label="Show all ' + list.length + ' badges">' +
                    '<span class="ut-badge-more__count">+' + hidden + '</span>' +
                    '<span class="ut-badge-more__label">Show all</span>' +
                '</button>';
        }
        return '<div class="ut-badge-row" role="list" aria-label="Badges">' + html + '</div>';
    }

    /** Fill (or clear + hide) a host element with a badge row. */
    function mountRow(el, badges, options) {
        if (!el) return;
        var html = renderRow(badges, options);
        el.innerHTML = html;
        el.hidden = !html;
    }

    function readCache(userId) {
        var hit = cache[userId];
        if (!hit) return null;
        if ((Date.now() - hit.at) > CACHE_TTL_MS) {
            delete cache[userId];
            return null;
        }
        return hit.badges;
    }

    /**
     * Badges for many users in one RPC.
     * @param {string[]} userIds
     * @param {object} [options] { force: boolean }
     * @returns {Promise<Object<string, string[]>>} user_id → badge ids (users without badges omitted)
     */
    async function fetchFor(userIds, options) {
        var force = !!(options && options.force);
        var out = Object.create(null);
        var missing = [];
        var seen = Object.create(null);
        (userIds || []).forEach(function (raw) {
            var id = String(raw || '').trim();
            if (!id || seen[id] || id.indexOf('guest_') === 0) return;
            seen[id] = true;
            var cached = force ? null : readCache(id);
            if (cached) {
                if (cached.length) out[id] = cached;
                return;
            }
            missing.push(id);
        });
        if (!missing.length || !window.usertypoDb) return out;
        try {
            var client = await window.usertypoDb.getClient();
            var result = await client.rpc('get_profile_badges', { p_ids: missing });
            if (result.error || !Array.isArray(result.data)) return out;
            var byId = Object.create(null);
            result.data.forEach(function (row) {
                if (row && row.user_id) byId[row.user_id] = normalize(row.badges);
            });
            var now = Date.now();
            missing.forEach(function (id) {
                var list = byId[id] || [];
                cache[id] = { at: now, badges: list };
                if (list.length) out[id] = list;
            });
        } catch (e) { /* badges are optional */ }
        return out;
    }

    async function fetchOne(userId, options) {
        var map = await fetchFor([userId], options);
        return map[String(userId || '').trim()] || [];
    }

    function invalidate(userId) {
        if (userId) delete cache[String(userId)];
    }

    // ── Show-all box ─────────────────────────────────────────────────────
    function $(id) {
        return document.getElementById(id);
    }

    function isOverlayOpen(id) {
        var overlay = $(id);
        return !!(overlay && !overlay.classList.contains('pointer-events-none'));
    }

    function isAllOpen() {
        return isOverlayOpen('badges-overlay');
    }

    /** Keep a badge box between the site header and footer. */
    function fitBetweenChrome(overlay) {
        var gap = 12;
        var top = gap;
        var bottom = gap;
        var header = document.querySelector('body > header');
        if (header) {
            var h = header.getBoundingClientRect();
            if (h.height > 0) top = Math.max(top, Math.round(h.bottom) + gap);
        }
        var footer = $('spa-shell-footer');
        if (footer && !footer.classList.contains('hidden')) {
            var f = footer.getBoundingClientRect();
            if (f.height > 0) bottom = Math.max(bottom, Math.round(window.innerHeight - f.top) + gap);
        }
        overlay.style.setProperty('--utb-top', top + 'px');
        overlay.style.setProperty('--utb-bottom', bottom + 'px');
    }

    function setOverlayOpen(overlayId, boxId, isOpen) {
        var overlay = $(overlayId);
        var box = $(boxId);
        if (!overlay || !box) return;
        if (isOpen) fitBetweenChrome(overlay);
        overlay.classList.toggle('pointer-events-none', !isOpen);
        overlay.classList.toggle('opacity-0', !isOpen);
        overlay.classList.toggle('pointer-events-auto', isOpen);
        overlay.classList.toggle('opacity-100', isOpen);
        box.classList.toggle('scale-95', !isOpen);
        box.classList.toggle('scale-100', isOpen);
        overlay.setAttribute('aria-hidden', isOpen ? 'false' : 'true');
    }

    function setAllOpen(isOpen) {
        setOverlayOpen('badges-overlay', 'badges-box', isOpen);
    }

    function renderItems(list) {
        return list.map(function (id, index) {
            var def = DEFS[id];
            return '<li class="ut-badge-item" style="--utb-i:' + index + '">' +
                renderOne(id, { size: 'lg', tip: false }) +
                '<div class="ut-badge-item__text">' +
                    '<p class="ut-badge-item__name ut-badge-item__name--' + id + '">' + escapeHtml(def.name) + '</p>' +
                    '<p class="ut-badge-item__desc">' + escapeHtml(def.description) + '</p>' +
                '</div>' +
            '</li>';
        }).join('');
    }

    function focusQuietly(el) {
        if (!el) return;
        try { el.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
    }

    function openAll(badges, username) {
        var list = normalize(badges);
        var listEl = $('badges-list');
        var titleEl = $('badges-title');
        if (!listEl || !list.length) return;
        if (titleEl) {
            titleEl.textContent = username ? (username + '\u2019s badges') : 'Badges';
        }
        listEl.innerHTML = renderItems(list);
        listEl.scrollTop = 0;
        setAllOpen(true);
        focusQuietly($('badges-close-btn'));
    }

    function closeAll() {
        setAllOpen(false);
    }

    // ── "New badge" notice (once per badge, claimed server-side) ─────────
    var claimedFor = Object.create(null);

    function isAwardOpen() {
        return isOverlayOpen('badge-award-overlay');
    }

    function openAward(badges) {
        var list = normalize(badges);
        var listEl = $('badge-award-list');
        if (!listEl || !list.length) return;
        var titleEl = $('badge-award-title');
        var subEl = $('badge-award-sub');
        if (titleEl) {
            titleEl.textContent = list.length === 1 ? 'New badge unlocked!' : list.length + ' new badges unlocked!';
        }
        if (subEl) {
            subEl.textContent = list.length === 1
                ? 'You\u2019ve been awarded a new badge. It now shows on your profile and the leaderboard.'
                : 'You\u2019ve been awarded new badges. They now show on your profile and the leaderboard.';
        }
        listEl.innerHTML = renderItems(list);
        listEl.scrollTop = 0;
        setOverlayOpen('badge-award-overlay', 'badge-award-box', true);
        focusQuietly($('badge-award-ok'));
    }

    function closeAward() {
        setOverlayOpen('badge-award-overlay', 'badge-award-box', false);
    }

    async function claimNewBadges(userId) {
        var id = String(userId || '').trim();
        if (!id || id.indexOf('guest_') === 0 || claimedFor[id] || !window.usertypoDb) return;
        claimedFor[id] = true;
        try {
            var client = await window.usertypoDb.getClient();
            var result = await client.rpc('claim_my_new_badges');
            if (result.error) {
                delete claimedFor[id];
                return;
            }
            var list = normalize(result.data);
            if (!list.length) return;
            invalidate(id);
            setTimeout(function () { openAward(list); }, 900);
        } catch (e) {
            delete claimedFor[id];
        }
    }

    /**
     * Claim new badges for the signed-in player without the award popup, so the
     * level-up screen can show them itself. Resolves to the new badge ids ([] if none).
     */
    async function claimForLevelUp() {
        var state = window.usertypoAuth && window.usertypoAuth.getState ? window.usertypoAuth.getState() : null;
        var id = state && state.isSignedIn && state.user ? String(state.user.id || '') : '';
        if (!id || id.indexOf('guest_') === 0 || !window.usertypoDb) return [];
        claimedFor[id] = true;
        try {
            var client = await window.usertypoDb.getClient();
            var result = await client.rpc('claim_my_new_badges');
            if (result.error) {
                delete claimedFor[id];
                return [];
            }
            var list = normalize(result.data);
            if (list.length) invalidate(id);
            return list;
        } catch (e) {
            delete claimedFor[id];
            return [];
        }
    }

    function onProfileSynced(event) {
        var profile = (event && event.detail && event.detail.profile) || window.__USERTYPO_PROFILE__;
        if (!profile || !profile.user_id) return;
        var state = window.usertypoAuth && window.usertypoAuth.getState ? window.usertypoAuth.getState() : null;
        if (!state || !state.isSignedIn || !state.user || state.user.id !== profile.user_id) return;
        claimNewBadges(profile.user_id);
    }

    function onDocumentClick(event) {
        var target = event.target;
        if (!target || !target.closest) return;
        if (isAwardOpen()) {
            if (target.closest('#badge-award-ok') || target.closest('#badge-award-close-btn')) {
                closeAward();
                return;
            }
            var awardBox = $('badge-award-box');
            if (awardBox && awardBox.contains(target)) return;
            var awardOverlay = $('badge-award-overlay');
            if (awardOverlay && awardOverlay.contains(target)) {
                event.stopPropagation();
                closeAward();
                return;
            }
        }
        var more = target.closest('.ut-badge-more');
        if (more) {
            event.preventDefault();
            event.stopPropagation();
            var ids = String(more.getAttribute('data-badges') || '').split(',');
            openAll(ids, more.getAttribute('data-username') || '');
            return;
        }
        if (!isAllOpen()) return;
        if (target.closest('#badges-close-btn')) {
            closeAll();
            return;
        }
        var box = $('badges-box');
        if (box && box.contains(target)) return;
        var overlay = $('badges-overlay');
        if (overlay && overlay.contains(target)) {
            event.stopPropagation();
            closeAll();
        }
    }

    function onKeyDown(event) {
        if (event.key !== 'Escape') return;
        if (isAwardOpen()) {
            event.stopPropagation();
            closeAward();
            return;
        }
        if (!isAllOpen()) return;
        // Capture phase: close only this box, not the profile box underneath.
        event.stopPropagation();
        closeAll();
    }

    // ── Hover tip (fixed to <body> so tables / scroll boxes never clip it) ──
    var TIP_DELAY_MS = 500;
    var tipEl = null;
    var tipTimer = null;
    var tipTarget = null;

    function ensureTip() {
        if (tipEl && tipEl.parentNode) return tipEl;
        tipEl = document.createElement('div');
        tipEl.className = 'ut-badge-tip';
        tipEl.setAttribute('role', 'tooltip');
        document.body.appendChild(tipEl);
        return tipEl;
    }

    function hideTip() {
        if (tipTimer) {
            clearTimeout(tipTimer);
            tipTimer = null;
        }
        tipTarget = null;
        if (tipEl) tipEl.classList.remove('is-visible');
    }

    function showTip(badge) {
        if (!badge || !document.contains(badge)) return;
        var tip = ensureTip();
        tip.textContent = badge.getAttribute('data-tip') || '';
        tip.classList.remove('is-visible');
        var rect = badge.getBoundingClientRect();
        var tipRect = tip.getBoundingClientRect();
        var margin = 8;
        var left = rect.left + rect.width / 2 - tipRect.width / 2;
        left = Math.max(margin, Math.min(left, window.innerWidth - tipRect.width - margin));
        var top = rect.top - tipRect.height - margin;
        if (top < margin) top = rect.bottom + margin;
        tip.style.left = Math.round(left) + 'px';
        tip.style.top = Math.round(top) + 'px';
        tip.classList.add('is-visible');
    }

    function onMouseOver(event) {
        var target = event.target;
        var badge = target && target.closest ? target.closest('.ut-badge[data-tip]') : null;
        if (badge === tipTarget) return;
        hideTip();
        if (!badge) return;
        tipTarget = badge;
        tipTimer = setTimeout(function () {
            tipTimer = null;
            if (tipTarget === badge) showTip(badge);
        }, TIP_DELAY_MS);
    }

    function onMouseOut(event) {
        if (!tipTarget) return;
        var next = event.relatedTarget;
        if (next && tipTarget.contains(next)) return;
        hideTip();
    }

    function boot() {
        document.addEventListener('click', onDocumentClick, true);
        document.addEventListener('keydown', onKeyDown, true);
        document.addEventListener('mouseover', onMouseOver);
        document.addEventListener('mouseout', onMouseOut);
        document.addEventListener('pointerdown', hideTip, true);
        window.addEventListener('scroll', hideTip, true);
        window.addEventListener('blur', hideTip);
        window.addEventListener('usertypo:profile-synced', onProfileSynced);
        // Reaching level 2 can earn the First 100 badge: check again once the level-up
        // screen is closed, so its "new badge" popup follows straight after.
        window.addEventListener('usertypo:level-up-closed', function () {
            var state = window.usertypoAuth && window.usertypoAuth.getState ? window.usertypoAuth.getState() : null;
            var id = state && state.isSignedIn && state.user ? state.user.id : null;
            if (!id) return;
            delete claimedFor[id];
            claimNewBadges(id);
        });
        window.addEventListener('resize', function () {
            if (isAllOpen()) fitBetweenChrome($('badges-overlay'));
            if (isAwardOpen()) fitBetweenChrome($('badge-award-overlay'));
        });
        if (window.__USERTYPO_PROFILE__) onProfileSynced(null);
    }

    window.usertypoBadges = {
        ORDER: ORDER.slice(),
        DEFS: DEFS,
        normalize: normalize,
        renderOne: renderOne,
        render: render,
        renderRow: renderRow,
        mountRow: mountRow,
        fetchFor: fetchFor,
        fetchOne: fetchOne,
        invalidate: invalidate,
        openAll: openAll,
        closeAll: closeAll,
        openAward: openAward,
        closeAward: closeAward,
        claimForLevelUp: claimForLevelUp,
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }
})();
