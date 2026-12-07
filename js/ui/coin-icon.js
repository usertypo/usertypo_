/**
 * Coin icon: dark glass octagon with the logo's pixel "o" (fixed coral) and "_" (theme accent).
 * Public API: window.usertypoCoinIcon.render({ size, className }) → HTML string.
 * Styles: .ut-coin in css/global.css.
 */
(function () {
    function render(opts) {
        var o = opts || {};
        var size = o.size ? String(o.size) : '';
        var style = size ? ' style="--coin-size:' + size.replace(/[^0-9a-z.%]/gi, '') + '"' : '';
        var cls = 'ut-coin' + (o.className ? ' ' + String(o.className).replace(/[^\w\- ]/g, '') : '');
        return (
            '<span class="' + cls + '"' + style + ' aria-hidden="true">' +
                '<span class="ut-coin__face">' +
                    '<span class="ut-coin__mark">' +
                        '<img class="ut-coin__o" src="/logo-assets/favicon-o.png" alt="" width="32" height="32" decoding="async" draggable="false">' +
                        '<span class="ut-coin__bar"></span>' +
                    '</span>' +
                '</span>' +
            '</span>'
        );
    }

    window.usertypoCoinIcon = { render: render };
})();
