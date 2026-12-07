/**
 * Coin icon: shiny gold 16-sided coin with the logo's "o_" engraved into it.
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
                        '<span class="ut-coin__o"></span>' +
                        '<span class="ut-coin__bar"></span>' +
                    '</span>' +
                '</span>' +
            '</span>'
        );
    }

    window.usertypoCoinIcon = { render: render };
})();
