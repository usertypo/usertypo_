/**
 * TEMPORARY: minigames-only launch.
 *
 * - Every route except /minigames and /minigames/<game> goes to /minigames
 *   (the router asks redirectFor() before it loads a page).
 * - The header account button does nothing when clicked.
 *
 * All other pages and their code stay in place and keep working; they just
 * can't be reached. To undo, revert the commit that added this file (it also
 * removes its <script> tag in index.html and the hook in js/router.js).
 */
(function () {
    function allowed(path) {
        return path === '/minigames' || String(path || '').indexOf('/minigames/') === 0;
    }

    window.usertypoMinigamesOnly = {
        redirectFor: function (path) {
            return allowed(path) ? null : '/minigames';
        },
    };

    // Window capture runs before the router's document-level link handler.
    window.addEventListener('click', function (e) {
        var btn = e.target && e.target.closest ? e.target.closest('#header-account-btn') : null;
        if (!btn) return;
        e.preventDefault();
        e.stopPropagation();
    }, true);
})();
