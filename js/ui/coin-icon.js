/**
 * Coin icon: pixel-art gold coin with the logo's "o_" lightly engraved into it.
 * Drawn as a 14×14 SVG pixel grid (crisp at 14px, 28px, ...).
 * Public API: window.usertypoCoinIcon.render({ size, className }) → HTML string.
 * Styles: .ut-coin in css/global.css.
 */
(function () {
    var N = 14;
    var C = (N - 1) / 2;
    var R = 7.05;

    var COLORS = {
        outline: '#7a4a0c',
        rimLight: '#ffe07a',
        rim: '#e0a426',
        rimDark: '#b9780f',
        faceLight: '#fff3b8',
        face: '#f7cd48',
        faceDark: '#e8b232',
        engrave: '#d9a12c',      // a touch darker than the face: a light engraving
        engraveEdge: '#fff0a6',  // light lip under each engraved pixel
    };

    // Smaller o_ (4×4 "o" + 3-wide "_" on its baseline), centered.
    var MARK = {};
    [
        [4, 5], [5, 5],
        [3, 6], [6, 6],
        [3, 7], [6, 7],
        [4, 8], [5, 8],
        [8, 8], [9, 8], [10, 8],
    ].forEach(function (p) { MARK[p[0] + ',' + p[1]] = true; });

    function inside(x, y) {
        if (x < 0 || y < 0 || x >= N || y >= N) return false;
        var dx = x - C, dy = y - C;
        return Math.sqrt(dx * dx + dy * dy) <= R;
    }

    var svgCache = null;
    function buildSvg() {
        if (svgCache) return svgCache;
        var rects = [];
        for (var y = 0; y < N; y++) {
            for (var x = 0; x < N; x++) {
                if (!inside(x, y)) continue;
                var dx = x - C, dy = y - C;
                var d = Math.sqrt(dx * dx + dy * dy);
                var light = -(dx + dy); // > 0 toward the top-left
                var color;
                if (!inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) || !inside(x, y + 1)) {
                    color = COLORS.outline;
                } else if (d > 5.1) {
                    color = light > 2 ? COLORS.rimLight : (light < -2 ? COLORS.rimDark : COLORS.rim);
                } else if (MARK[x + ',' + y]) {
                    color = COLORS.engrave;
                } else if (MARK[x + ',' + (y - 1)]) {
                    color = COLORS.engraveEdge;
                } else {
                    // Shine and shade only near the rim, so the face behind the o_ stays flat.
                    color = light > 5.5 ? COLORS.faceLight : (light < -5.5 ? COLORS.faceDark : COLORS.face);
                }
                rects.push('<rect x="' + x + '" y="' + y + '" width="1" height="1" fill="' + color + '"/>');
            }
        }
        svgCache =
            '<svg class="ut-coin__svg" viewBox="0 0 ' + N + ' ' + N + '" shape-rendering="crispEdges" ' +
            'xmlns="http://www.w3.org/2000/svg" focusable="false">' + rects.join('') + '</svg>';
        return svgCache;
    }

    function render(opts) {
        var o = opts || {};
        var size = o.size ? String(o.size) : '';
        var style = size ? ' style="--coin-size:' + size.replace(/[^0-9a-z.%]/gi, '') + '"' : '';
        var cls = 'ut-coin' + (o.className ? ' ' + String(o.className).replace(/[^\w\- ]/g, '') : '');
        return '<span class="' + cls + '"' + style + ' aria-hidden="true">' + buildSvg() + '</span>';
    }

    window.usertypoCoinIcon = { render: render };
})();
